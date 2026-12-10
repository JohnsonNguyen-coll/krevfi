import { assets, day, venues } from '../frontend/src/markets.js';

import { managedHistories, nativeSources, reyaCurrent, txflowCurrent } from './fundingSources.js';

const cache = new Map();
export function normalizeHistory(raw, start, end, now = Date.now(), periodMinutes = 60) {
  const interval = periodMinutes * 60_000;
  const bucket = new Map();
  const latestSettled = Math.floor((now - 120_000) / interval) * interval;
  for (const event of raw) {
    const time = Math.floor(event.time / interval) * interval;
    if (Number.isFinite(event.rate) && time >= start && time < end && time <= latestSettled) {
      bucket.set(time, { time, rate: event.rate });
    }
  }
  const first = Math.ceil(start / interval) * interval;
  const last = Math.min(latestSettled, Math.ceil(end / interval) * interval - interval);
  let missing = 0;
  for (let time = first; time <= last; time += interval) {
    if (!bucket.has(time)) missing += 1;
  }
  const events = [...bucket.values()].sort((a, b) => a.time - b.time);
  return { events, coverage: !events.length ? 'empty' : missing ? 'partial' : 'complete', missing };
}

async function getSeries(venue, asset, start, end, managed) {
  const base = { venue, asset: asset.id, coverage: 'unavailable', events: [] };
  const source = venue === 'txflow' ? txflowCurrent : venue === 'reya' ? reyaCurrent : null;
  const current = await source?.(asset).catch(() => undefined);
  try {
    const direct = nativeSources[venue];
    const bundle = direct ? undefined : await managed;
    if (bundle === null) return { ...base, current, coverage: 'error' };
    const result = direct ? await direct(asset, start, end) : bundle.get(venue);
    if (!result) return { ...base, current, coverage: direct ? 'no-market' : 'history-required' };
    const normalized = normalizeHistory(result.rows, start, end, Date.now(), result.periodMinutes);
    return {
      ...base, ...normalized, current, symbol: result.symbol,
      coverage: result.truncated ? 'partial' : normalized.coverage,
      source: direct ? 'venue' : 'loris',
    };
  } catch {
    return { ...base, current, coverage: 'error' };
  }
}

export async function fundingResponse(request, response, next, config = {}) {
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
  const market = assets.find(row => row.id === asset);
  const key = [asset, start, end].join(':');
  const now = Date.now();
  for (const [entry, value] of cache) if (value.expires <= now) cache.delete(entry);
  const existing = cache.get(key);
  const managed = existing ? null : managedHistories(market, start, end, config.LORIS_API_KEY)
    .catch(() => null);
  const records = existing?.records ?? Promise.all(venues.map(venue => getSeries(venue.id, market, start, end, managed)));
  if (!existing && cache.size < 250) cache.set(key, { records, expires: now + 30_000 });
  return send(200, { start, end, asset, series: await records });
}
