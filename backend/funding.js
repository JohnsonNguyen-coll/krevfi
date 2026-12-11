import { assets, day, venues } from '../frontend/src/markets.js';

import { currentSources, loadMarketCatalog, managedHistories, nativeSources, reyaCurrent, txflowCurrent } from './fundingSources.js';

const cache = new Map();
const currentCache = new Map();
const validAsset = /^[A-Za-z0-9][A-Za-z0-9._-]{0,31}$/;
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

async function readCurrentRates(market, getLiveRate) {
  const now = Date.now();
  for (const [id, entry] of currentCache) if (entry.expires <= now) currentCache.delete(id);
  const cached = currentCache.get(market.id);
  if (cached) return cached.snapshot;
  const snapshot = (async () => {
    const feeds = Object.entries(currentSources);
    const values = await Promise.allSettled(feeds.map(async ([venue, load]) => {
      const value = getLiveRate?.(venue, market.id) ?? await load(market);
      if (!Number.isFinite(value?.rate) || !Number.isFinite(value?.periodMinutes) || value.periodMinutes <= 0) return null;
      return { venue, rate: value.rate, periodMinutes: value.periodMinutes };
    }));
    if (values.every(result => result.status === 'rejected')) throw new Error('Current funding feeds are unavailable.');
    return {
      asset: market.id,
      checkedAt: Date.now(),
      rates: values.flatMap(result => result.status === 'fulfilled' && result.value ? [result.value] : []),
    };
  })();
  if (currentCache.size < 250) currentCache.set(market.id, { snapshot, expires: now + 25_000 });
  return snapshot;
}

export async function fundingResponse(request, response, next, config = {}, getLiveRate) {
  const url = new URL(request.url, 'http://localhost');
  if (!['/api/funding', '/api/funding/current', '/api/markets'].includes(url.pathname)) return next();
  const send = (status, body) => {
    response.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    response.end(JSON.stringify(body));
  };
  if (request.method !== 'GET') return send(405, { error: 'Use GET.' });
  if (url.pathname === '/api/markets') {
    try { return send(200, { assets: [...(await loadMarketCatalog()).values()] }); }
    catch { return send(503, { error: 'Market listings are unavailable.' }); }
  }
  const asset = url.searchParams.get('asset') ?? 'NVDA';
  const isCurrent = url.pathname === '/api/funding/current';
  const start = Date.parse(url.searchParams.get('start'));
  const end = Date.parse(url.searchParams.get('end'));
  if (!validAsset.test(asset)) return send(400, { error: 'Choose a valid market.' });
  if (!isCurrent && (!Number.isFinite(start) || !Number.isFinite(end) || start >= end || end > Date.now() + 60_000
      || end - start > 30 * day)) {
    return send(400, { error: 'Choose a valid market and a past date range of up to 30 days.' });
  }
  const market = assets.find(row => row.id === asset) ?? (await loadMarketCatalog().catch(() => undefined))?.get(asset);
  if (!market) return send(404, { error: 'This asset is unavailable in the current market listings.' });
  if (isCurrent) {
    try { return send(200, await readCurrentRates(market, getLiveRate)); }
    catch { return send(503, { error: 'Current funding feeds are unavailable.' }); }
  }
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
