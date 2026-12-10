import { assets, day, venues } from '../frontend/src/markets.js';

const hour = day / 24;
const cache = new Map();
const adapters = {
  tradexyz: { symbol: asset => 'xyz:' + asset, history: hyperliquidHistory },
  qfex: { symbol: asset => asset + '-USD', history: qfexHistory },
};
const marketIds = new Set(assets.filter(asset => !asset.coin).map(asset => asset.id));

async function requestJson(url, init = {}) {
  const response = await fetch(url, {
    ...init, signal: AbortSignal.timeout(10_000),
    headers: { Accept: 'application/json', ...init.headers },
  });
  if (!response.ok) throw new Error('Upstream HTTP ' + response.status);
  return response.json();
}

async function hyperliquidHistory(symbol, start, end) {
  const payload = await requestJson('https://api.hyperliquid.xyz/info', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ type: 'fundingHistory', coin: symbol, startTime: start, endTime: end - 1 }),
  });
  if (!Array.isArray(payload)) throw new Error('Invalid funding history');
  return payload.map(row => ({ time: Number(row.time), rate: Number(row.fundingRate) }));
}

async function qfexHistory(symbol, start, end) {
  const url = new URL('https://api.qfex.com/funding/' + encodeURIComponent(symbol));
  url.search = new URLSearchParams({
    intervalMinutes: '60', fromISO: new Date(start).toISOString(), toISO: new Date(end).toISOString(),
  });
  const payload = await requestJson(url);
  const rows = Array.isArray(payload) ? payload : payload.data ?? payload.funding ?? payload.windows;
  if (!Array.isArray(rows)) throw new Error('Invalid funding history');
  return rows.map(row => ({ time: Date.parse(row.windowStart), rate: Number(row.rate) }));
}

export function normalizeHistory(raw, start, end, now = Date.now()) {
  const bucket = new Map();
  const latestSettled = Math.floor((now - 120_000) / hour) * hour;
  for (const event of raw) {
    const time = Math.floor(event.time / hour) * hour;
    if (Number.isFinite(event.rate) && time >= start && time < end && time <= latestSettled) {
      bucket.set(time, { time, rate: event.rate });
    }
  }
  const first = Math.ceil(start / hour) * hour;
  const last = Math.min(latestSettled, Math.ceil(end / hour) * hour - hour);
  let missing = 0;
  for (let time = first; time <= last; time += hour) {
    if (!bucket.has(time)) missing += 1;
  }
  const events = [...bucket.values()].sort((a, b) => a.time - b.time);
  return { events, coverage: !events.length ? 'empty' : missing ? 'partial' : 'complete', missing };
}

async function getSeries(venue, asset, start, end) {
  const adapter = adapters[venue];
  if (!adapter || !marketIds.has(asset)) return { venue, asset, coverage: 'unavailable', events: [] };
  const symbol = adapter.symbol(asset);
  try {
    const result = await adapter.history(symbol, start, end);
    return { venue, asset, symbol, ...normalizeHistory(result, start, end) };
  } catch {
    return { venue, asset, symbol, coverage: 'error', events: [] };
  }
}

export async function fundingResponse(request, response, next) {
  const url = new URL(request.url, 'http://localhost');
  if (url.pathname !== '/api/funding') return next();
  const send = (status, body) => {
    response.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    response.end(JSON.stringify(body));
  };
  if (request.method !== 'GET') return send(405, { error: 'Use GET.' });
  const start = Date.parse(url.searchParams.get('start'));
  const end = Date.parse(url.searchParams.get('end'));
  const asset = url.searchParams.get('asset') ?? 'NVDA';
  if (!Number.isFinite(start) || !Number.isFinite(end) || start >= end || end > Date.now() + 60_000
      || end - start > 30 * day || !assets.some(row => row.id === asset)) {
    return send(400, { error: 'Choose a valid market and a past date range of up to 30 days.' });
  }
  const key = [asset, start, end].join(':');
  const now = Date.now();
  for (const [entry, value] of cache) if (value.expires <= now) cache.delete(entry);
  const existing = cache.get(key);
  const records = existing?.records ?? Promise.all(venues.map(venue => getSeries(venue.id, asset, start, end)));
  if (!existing && cache.size < 250) cache.set(key, { records, expires: now + 30_000 });
  return send(200, { start, end, asset, series: await records });
}
