import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compareFunding, day, estimatePlatformFee } from '../frontend/src/markets.js';
import { normalizeHistory } from '../backend/funding.js';
import { currentSources, nativeSources } from '../backend/fundingSources.js';
import { fundingStreamSources, normalizeStreamRate } from '../backend/fundingStreamSources.js';
import { mergeFundingRates } from '../frontend/src/features/funding/useFundingStream.js';
import { qfexProductCategory, referenceAssetId, referenceAssetTicker } from '../backend/referenceMarkets.js';
import { decibelFundingRows, decodeDecibelSnapshot } from '../backend/fundingDecibelHistory.js';
import { decibelMarketAddress, decibelPriceEvent, decodeDecibelFunding } from '../backend/fundingDecibel.js';

const hour = day / 24;
const start = Date.parse('2026-11-01T00:00:00Z');

test('maps curated reference contracts without confusing alternate indices or ETFs', () => {
  assert.equal(referenceAssetTicker('tradexyz', 'US500'), 'SP500');
  assert.equal(referenceAssetTicker('tradexyz', 'US100'), undefined);
  assert.equal(referenceAssetId('tradexyz', 'XYZ100'), 'XYZ100');
  assert.equal(referenceAssetId('lighter', 'XAG'), 'SILVER');
  assert.equal(referenceAssetId('qfex', 'CL'), 'WTI');
  assert.equal(referenceAssetId('ondo', 'QQQ'), 'QQQ');
  assert.equal(qfexProductCategory('US500'), 'INDEX');
  assert.equal(qfexProductCategory('WTI'), 'COMMODITY');
  assert.equal(qfexProductCategory('AAPL'), 'EQUITY');
});

test('accepts only the committed Decibel index for the requested funding hour', () => {
  const state = {
    funding_rate_history: { charging_mode: {
      __variant__: 'PeriodicV2', funding_period_us: String(hour * 1000), last_funding_charged_us: String(start * 1000),
    } },
    price_history: { committed_snapshot: { mark_px: '1500000000', funding_index: { index: '-3000000000000000' } } },
  };
  assert.deepEqual(decodeDecibelSnapshot(state, start), { price: 1_500_000_000, index: '-3000000000000000' });
  assert.equal(decodeDecibelSnapshot(state, start + hour), null);
});

test('recovers signed Decibel accrual only across consecutive Aptos snapshots', () => {
  const rows = decibelFundingRows([
    { funding_at: start, funding_index: '10000000000000000', mark_price: '1500000000' },
    { funding_at: start + hour, funding_index: '9999981250000000', mark_price: '1501000000' },
    { funding_at: start + 3 * hour, funding_index: '9999943750000000', mark_price: '1500000000' },
  ], start + hour, start + 3 * hour);
  assert.deepEqual(rows, [{ time: start + hour, rate: -0.0000125 }]);
});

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

test('compares scan totals across assets and excludes incomplete histories', () => {
  const rows = compareFunding([
    { asset: 'BTC', venue: 'reya', coverage: 'complete', settledTotal: -0.001 },
    { asset: 'BTC', venue: 'lighter', coverage: 'complete', settledTotal: 0.002 },
    { asset: 'BTC', venue: 'ondo', coverage: 'partial', settledTotal: 0.5 },
    { asset: 'NVDA', venue: 'reya', coverage: 'complete', settledTotal: 0.003 },
    { asset: 'NVDA', venue: 'lighter', coverage: 'complete', settledTotal: 0.001 },
  ], start, start + day);
  assert.deepEqual(rows.map(row => [row.asset, row.long.venue, row.short.venue]), [
    ['BTC', 'reya', 'lighter'], ['NVDA', 'lighter', 'reya'],
  ]);
  assert.equal(rows[0].spread, 0.003);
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

test('normalizes Reya accrued funding against hourly opening notional', async t => {
  const boundary = start + hour;
  t.mock.method(globalThis, 'fetch', async url => {
    if (url.pathname.endsWith('/summary')) return Response.json([
      { symbol: 'ETHRUSDPERP', status: 'TRADING', fundingRate: '0.00125' },
    ]);
    if (url.pathname.includes('/fundingRateHistory/')) return Response.json({ data: [
      { timestamp: start, fundingRate: '99', fundingPerUnit: '0.15' },
      { timestamp: boundary, fundingRate: '99' },
    ] });
    return Response.json({ t: [start / 1000, boundary / 1000], o: ['1500', '1500'] });
  });
  const result = await nativeSources.reya({ id: 'ETH' }, boundary, boundary + hour + 1);
  const normalized = normalizeHistory(result.rows, boundary, boundary + hour + 1, boundary + 2 * hour);
  assert.equal(normalized.coverage, 'partial');
  assert.ok(Math.abs(normalized.events[0].rate - 0.0001) < 1e-12);
  assert.equal(normalized.events[0].time, boundary);
});

test('converts the Reya hourly percentage to a fractional rate', async t => {
  t.mock.method(globalThis, 'fetch', async () => Response.json([
    { symbol: 'ETHRUSDPERP', status: 'TRADING', fundingRate: '0.00125' },
  ]));
  const { rate, periodMinutes } = await currentSources.reya({ id: 'ETH' });
  assert.equal(rate, 0.0000125);
  assert.equal(periodMinutes, 60);
});

test('queries the listed Ondo market and preserves its zero current funding rate', async t => {
  t.mock.method(globalThis, 'fetch', async url => {
    if (url.pathname === '/v1/markets') return Response.json({
      result: { perps: { tradingPairs: [
        { market: 'NVDA-USD.P', pair: { base: 'NVDA', quote: 'USD' }, tradingState: 'TRADING' },
      ] } },
    });
    assert.equal(url.pathname, '/v1/perps/funding_rates');
    assert.equal(url.searchParams.get('market'), 'NVDA-USD.P');
    return Response.json({ result: { market: 'NVDA-USD.P', rate: '0' } });
  });
  assert.deepEqual(await currentSources.ondo({ id: 'NVDA' }), { rate: 0, periodMinutes: 60 });
});

test('decodes the newest fresh Decibel event and keeps the signed funding rate', () => {
  const address = decibelMarketAddress('NVDA');
  assert.equal(address, 'ba75819769a69d5d98fbc038ab964bea5ac691168bdcbb0a8815412c60527bb6');
  const now = 1_796_967_600_000;
  const event = (market, dailyRate, age) => ({
    type: decibelPriceEvent,
    data: {
      __variant__: 'V2',
      market: { inner: '0x' + market },
      funding: {
        instant_daily_funding_rate: dailyRate,
        funding_period_us: '3600000000',
        outstanding_funding_timestamp_us: String((now - age) * 1000),
      },
    },
  });
  const rates = decodeDecibelFunding([
    [{ events: [event(address, '-600', 3000), event(decibelMarketAddress('ETH'), '0', 2000)] }],
    [{ events: [event(address, '300', 9000), event(decibelMarketAddress('BTC'), '300', 121000)] }],
  ], now);
  const { rate, periodMinutes, time } = rates.get(address);
  assert.ok(Math.abs(rate - (-0.000025)) < 1e-12);
  assert.equal(periodMinutes, 60);
  assert.equal(time, now - 3000);
  assert.equal(rates.get(decibelMarketAddress('ETH')).rate, 0);
  assert.equal(rates.has(decibelMarketAddress('BTC')), false);
});

test('stream adapters keep funding units consistent with their respective snapshot feeds', () => {
  const lighterMarket = { marketId: 110 };
  assert.deepEqual(normalizeStreamRate(fundingStreamSources.lighter, {
    channel: 'market_stats:110', market_stats: { current_funding_rate: '0.0019', funding_rate: '0.0024' },
  }, lighterMarket), { rate: 0.000019, periodMinutes: 60 });
  assert.equal(normalizeStreamRate(fundingStreamSources.lighter, {
    channel: 'market_stats:10', market_stats: { current_funding_rate: '0.0004' },
  }, lighterMarket), undefined);
  assert.deepEqual(normalizeStreamRate(fundingStreamSources.risex, {
    type: 'update', channel: 'expected_funding_rate', data: [{ market_id: '36', estimated_rate: '0' }],
  }, { marketId: 36, periodMinutes: 120 }), { rate: 0, periodMinutes: 120 });
  const txflow = normalizeStreamRate(fundingStreamSources.txflow, {
    channel: 'activeAssetCtx', data: { coin: '122', ctx: { funding: '0.00125', prevFundingTime: 0, nextFundingTime: 3_600_000 } },
  }, { marketId: 122 });
  assert.deepEqual(txflow, { rate: 0.0000125, periodMinutes: 60 });
});

test('prefers a fresh stream rate and falls back to snapshots for quiet or disconnected feeds', () => {
  const checkedAt = 120_000;
  const snapshot = { asset: 'NVDA', checkedAt, rates: [
    { venue: 'tradexyz', rate: 0.003 }, { venue: 'ondo', rate: 0.002 }, { venue: 'decibel', rate: 0.01 },
  ] };
  const live = new Map([
    ['tradexyz', { venue: 'tradexyz', rate: 0, receivedAt: 119_000 }],
    ['ondo', { venue: 'ondo', rate: 0.008, receivedAt: 59_000 }],
  ]);
  assert.deepEqual(mergeFundingRates(snapshot, live, 'NVDA').rates, [
    { venue: 'tradexyz', rate: 0, receivedAt: 119_000, live: true }, ...snapshot.rates.slice(1),
  ]);
  assert.equal(mergeFundingRates(snapshot, null, 'NVDA'), snapshot);
});
