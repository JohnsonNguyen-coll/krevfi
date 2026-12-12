import { assets, day, venues } from '../frontend/src/markets.js';

import { currentSources, loadMarketCatalog, managedHistories, nativeSources } from './fundingSources.js';

const cache = new Map();
const currentCache = new Map();
const scanCache = new Map();
const scanMarkets = new Map();
const scanPageSize = 4;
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
  try {
    const direct = nativeSources[venue];
    const bundle = direct ? undefined : await managed;
    if (bundle === null) return { ...base, coverage: 'error' };
    const result = direct ? await direct(asset, start, end) : bundle.get(venue);
    if (!result) return { ...base, coverage: direct ? 'no-market' : 'history-required' };
    const normalized = normalizeHistory(result.rows, start, end, Date.now(), result.periodMinutes);
    return {
      ...base, ...normalized, symbol: result.symbol,
      coverage: result.truncated ? 'partial' : normalized.coverage,
      source: direct ? 'venue' : 'loris',
    };
  } catch {
    return { ...base, coverage: 'error' };
  }
}

function historicalSeries(market, start, end, providerKey) {
  const key = [market.id, start, end, Boolean(providerKey)].join(':');
  const now = Date.now();
  for (const [entry, value] of cache) if (value.expires <= now) cache.delete(entry);
  const existing = cache.get(key);
  if (existing) return existing.records;
  const managed = managedHistories(market, start, end, providerKey).catch(() => null);
  const records = Promise.all(venues.map(venue => getSeries(venue.id, market, start, end, managed)));
  if (cache.size < 250) cache.set(key, { records, expires: now + 30_000 });
  return records;
}

function marketsForScan(start, end, providerKey) {
  const key = [start, end, Boolean(providerKey)].join(':');
  const now = Date.now();
  for (const [entry, value] of scanMarkets) if (value.expires <= now) scanMarkets.delete(entry);
  const existing = scanMarkets.get(key);
  if (existing) return existing.markets;
  const markets = loadMarketCatalog().then(catalog => [...catalog.values()].map(asset => ({
    ...asset, sourceCount: asset.venues.filter(venue => nativeSources[venue] || providerKey).length,
  })).filter(asset => asset.sourceCount >= 2).sort((a, b) => b.sourceCount - a.sourceCount || a.id.localeCompare(b.id)));
  if (scanMarkets.size < 50) {
    scanMarkets.set(key, { markets, expires: now + 600_000 });
    markets.catch(() => scanMarkets.delete(key));
  }
  return markets;
}

async function scanHistorical(start, end, offset, providerKey) {
  const now = Date.now();
  const key = [start, end, offset, Boolean(providerKey)].join(':');
  for (const [entry, value] of scanCache) if (value.expires <= now) scanCache.delete(entry);
  const existing = scanCache.get(key);
  if (existing) return existing.result;

  const result = (async () => {
    const candidates = await marketsForScan(start, end, providerKey);
    const batch = candidates.slice(offset, offset + scanPageSize);
    const series = (await Promise.all(batch.map(asset => historicalSeries(asset, start, end, providerKey)))).flat()
      .filter(row => row.coverage === 'complete')
      .map(({ events, ...row }) => ({ ...row, settledTotal: events.reduce((sum, event) => sum + event.rate, 0) }));
    const scanned = Math.min(candidates.length, offset + batch.length);
    return { start, end, series, scanned, total: candidates.length, nextOffset: scanned < candidates.length ? scanned : null };
  })();
  if (scanCache.size < 250) {
    scanCache.set(key, { result, expires: now + 180_000 });
    result.catch(() => scanCache.delete(key));
  }
  return result;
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
  if (!['/api/funding', '/api/funding/current', '/api/funding/scan', '/api/markets'].includes(url.pathname)) return next();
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
  if (url.pathname === '/api/funding/scan') {
    const offset = Number(url.searchParams.get('offset') ?? 0);
    if (!Number.isInteger(offset) || offset < 0) return send(400, { error: 'Invalid funding scan offset.' });
    try { return send(200, await scanHistorical(start, end, offset, config.LORIS_API_KEY)); }
    catch { return send(503, { error: 'The funding scan could not load market listings.' }); }
  }
  const market = assets.find(row => row.id === asset) ?? (await loadMarketCatalog().catch(() => undefined))?.get(asset);
  if (!market) return send(404, { error: 'This asset is unavailable in the current market listings.' });
  if (isCurrent) {
    try { return send(200, await readCurrentRates(market, getLiveRate)); }
    catch { return send(503, { error: 'Current funding feeds are unavailable.' }); }
  }
  return send(200, { start, end, asset, series: await historicalSeries(market, start, end, config.LORIS_API_KEY) });
}
