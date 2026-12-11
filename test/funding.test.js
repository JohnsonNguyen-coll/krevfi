import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compareFunding, day, estimatePlatformFee } from '../frontend/src/markets.js';
import { normalizeHistory } from '../backend/funding.js';
import { currentSources } from '../backend/fundingSources.js';

const hour = day / 24;
const start = Date.parse('2026-11-01T00:00:00Z');

test('uses a half-open window, actual elapsed days, and settled events from either cadence', () => {
  const end = start + day;
  const [row] = compareFunding([
    { asset: 'NVDA', venue: 'qfex', coverage: 'complete', events: [
      { time: start, rate: 0.0001 }, { time: start + 8 * hour, rate: -0.0002 },
      { time: end, rate: 0.01 },
    ] },
    { asset: 'NVDA', venue: 'tradexyz', coverage: 'complete', events: [
      { time: start + hour, rate: 0.0001 }, { time: start + 2 * hour, rate: 0.0002 },
    ] },
    { asset: 'NVDA', venue: 'reya', coverage: 'partial', events: [{ time: start, rate: 0.999 }] },
  ], start, end);
  assert.equal(row.long.venue, 'qfex');
  assert.equal(row.short.venue, 'tradexyz');
  assert.ok(Math.abs(row.spread - 0.0004) < 1e-12);
  assert.ok(Math.abs(row.apr - 0.146) < 1e-12);
});

test('deduplicates hourly records and refuses missing settlements', () => {
  const end = start + 3 * hour;
  const row = normalizeHistory([
    { time: start, rate: 0 },
    { time: start, rate: 0.0001 },
    { time: start + 2 * hour, rate: -0.0001 },
    { time: end, rate: 0.1 },
  ], start, end, end + hour);
  assert.equal(row.coverage, 'partial');
  assert.equal(row.missing, 1);
  assert.deepEqual(row.events.map(event => event.rate), [0.0001, -0.0001]);
});

test('charges three basis points for each opening and closing fill', () => {
  assert.ok(Math.abs(estimatePlatformFee(400) - 0.48) < 1e-12);
  assert.equal(estimatePlatformFee(0), null);
  assert.equal(estimatePlatformFee(Infinity), null);
});

test('includes settlements published just after the hourly boundary', () => {
  const end = start + 30 * 60_000;
  const row = normalizeHistory([{ time: start + 418, rate: 0.0001 }], start, end, end);
  assert.equal(row.coverage, 'complete');
  assert.deepEqual(row.events, [{ time: start, rate: 0.0001 }]);
});

test('uses the requested Bullet market estimate when premium index returns multiple markets', async t => {
  t.mock.method(globalThis, 'fetch', async url => Response.json(url.pathname.endsWith('/exchangeInfo') ? {
    symbols: [{ symbol: 'NVDA-USD', baseAsset: 'NVDA', quoteAsset: 'USD', status: 'TRADING' }],
  } : [
    { symbol: 'BTC-USD', estimatedFundingRate: '0.02' },
    { symbol: 'NVDA-USD', estimatedFundingRate: '0', lastFundingRate: '0.01' },
  ]));
  assert.deepEqual(await currentSources.bullet({ id: 'NVDA' }), { rate: 0, periodMinutes: 60 });
});

test('converts the Reya hourly percentage to a fractional rate', async t => {
  t.mock.method(globalThis, 'fetch', async () => Response.json([
    { symbol: 'ETHRUSDPERP', status: 'TRADING', fundingRate: '0.00125' },
  ]));
  const { rate, periodMinutes } = await currentSources.reya({ id: 'ETH' });
  assert.equal(rate, 0.0000125);
  assert.equal(periodMinutes, 60);
});
