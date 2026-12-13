import { supportsDecibelHistory } from './fundingDecibelHistory.js';
import { createRadarCache } from './radarCache.js';
import { day, fundingAssets, fundingVenues } from '../frontend/src/markets.js';

import { referenceAssetTicker } from './referenceMarkets.js';
import { pairTradeAssetIds } from './trading/pairs.js';
import { currentSources, loadMarketCatalog, nativeSources } from './fundingSources.js';

const fallbackCache = createRadarCache();
const currentCache = new Map();
const historyVenues = fundingVenues.filter(venue => venue.id !== 'decibel');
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

async function getSeries(venue, asset, start, end, readDecibel) {
  const base = { venue, asset: asset.id, coverage: 'unavailable', events: [] };
  try {
    const direct = venue === 'decibel' ? readDecibel : nativeSources[venue];
    if (!direct) return { ...base, coverage: 'history-required' };
    const result = await direct(asset, start, end);
    if (!result) return { ...base, coverage: 'no-market' };
    const normalized = normalizeHistory(result.rows, start, end, Date.now(), result.periodMinutes);
    return {
      ...base, ...normalized, symbol: result.symbol,
      coverage: result.truncated ? 'partial' : normalized.coverage,
      source: 'venue', ...(result.pending && { pending: true }),
    };
  } catch {
    return { ...base, coverage: 'error' };
  }
}

function historicalSeries(market, start, end) {
  return Promise.all(historyVenues.map(venue => getSeries(venue.id, market, start, end)));
}

function stable(rows) {
  return Array.isArray(rows) && rows.every(row => !row.pending && row.coverage !== 'error');
}

function scanHistorical(cache, start, end, offset) {
  return cache.get(`scan:${start}:${end}:${offset}`, 180_000, async () => {
    const batch = fundingAssets.slice(offset);
    const rows = (await Promise.all(batch.map(asset => historicalSeries(asset, start, end)))).flat();
    const series = rows.filter(row => row.coverage === 'complete').map(scanTotal);
    return { stable: stable(rows), series };
  }, result => Array.isArray(result.series) && result.series.length > 0 && (result.stable || 30_000));
}

async function readCurrentRates(market, getLiveRate) {
  const now = Date.now();
  for (const [id, entry] of currentCache) if (entry.expires <= now) currentCache.delete(id);
  const cached = currentCache.get(market.id);
  if (cached) return cached.snapshot;
  const snapshot = (async () => {
    const feeds = Object.entries(currentSources).filter(([venue]) => referenceAssetTicker(venue, market.id));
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

function scanTotal({ events, ...row }) {
  return { ...row, settledTotal: events.reduce((sum, event) => sum + event.rate, 0),
    absoluteSettledTotal: events.reduce((sum, event) => sum + Math.abs(event.rate), 0) };
}

export async function fundingResponse(request, response, next, getLiveRate, readDecibel, cache = fallbackCache) {
  const url = new URL(request.url, 'http://localhost');
  if (!['/api/funding', '/api/funding/current', '/api/funding/scan', '/api/markets'].includes(url.pathname)) return next();
  const send = (status, body) => {
    response.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    response.end(JSON.stringify(body));
  };
  if (request.method !== 'GET') return send(405, { error: 'Use GET.' });
  if (url.pathname === '/api/markets') {
    try {
      const catalog = new Map(await loadMarketCatalog());
      for (const id of pairTradeAssetIds) {
        catalog.set(id, { id, ...catalog.get(id), fundingRadar: true });
      }
      return send(200, { assets: [...catalog.values()] });
    }
    catch { return send(503, { error: 'Market listings are unavailable.' }); }
  }
  const isCurrent = url.pathname === '/api/funding/current';
  const start = Date.parse(url.searchParams.get('start'));
  const end = Date.parse(url.searchParams.get('end'));
  if (!isCurrent && (!Number.isFinite(start) || !Number.isFinite(end) || start >= end || end > Date.now() + 60_000
      || end - start > 30 * day)) {
    return send(400, { error: 'Choose a valid market and a past date range of up to 30 days.' });
  }
  if (url.pathname === '/api/funding/scan') {
    const offset = Number(url.searchParams.get('offset') ?? 0);
    if (!Number.isInteger(offset) || offset < 0) return send(400, { error: 'Invalid funding scan offset.' });
    try {
      const [scan, decibel] = await Promise.all([
        scanHistorical(cache, start, end, offset),
        !readDecibel ? [] : cache.get(`decibel-scan:${start}:${end}:${offset}`, 30_000, async () => {
          const rows = await Promise.all(fundingAssets.slice(offset).map(asset => getSeries('decibel', asset, start, end, readDecibel)));
          return rows.map(scanTotal);
        }, stable),
      ]);
      const series = [...scan.series, ...decibel.filter(row => row.coverage === 'complete')];
      return send(200, { start, end, series, scanned: fundingAssets.length, total: fundingAssets.length, nextOffset: null,
        decibelPending: decibel.some(row => row.pending) });
    } catch { return send(503, { error: 'The funding scan could not load market listings.' }); }
  }
  const asset = url.searchParams.get('asset') ?? fundingAssets[0].id;
  if (!pairTradeAssetIds.has(asset)) return send(404, { error: 'Choose a supported Funding Radar asset.' });
  const market = { id: asset };
  if (isCurrent) {
    try { return send(200, await readCurrentRates(market, getLiveRate)); }
    catch { return send(503, { error: 'Current funding feeds are unavailable.' }); }
  }
  const [series, decibel] = await Promise.all([
    cache.get(`history:${asset}:${start}:${end}`, 30_000, () => historicalSeries(market, start, end), stable),
    !readDecibel || !supportsDecibelHistory(asset)
      ? getSeries('decibel', market, start, end, readDecibel)
      : cache.get(`decibel:${asset}:${start}:${end}`, 30_000, () => getSeries('decibel', market, start, end, readDecibel),
          row => stable([row])),
  ]);
  return send(200, { start, end, asset, series: [...series, decibel], decibelPending: Boolean(decibel.pending) });
}
