import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dec, positiveLevels } from './book.js';
import { projectFundingNet } from '../../frontend/src/features/funding/projectFundingNet.js';
import { createRadarCostReader, estimateRadarCosts } from './radarCosts.js';

const market = (fee, bids, asks) => ({
  bids: positiveLevels(bids), asks: positiveLevels(asks), step: dec(1),
  minimum: dec(1), time: Date.now(), radarTakerRate: fee,
});

test('separates spread and depth slippage and bills all four fill notionals', () => {
  const long = market(0, [[99, 1], [98, 10]], [[101, 1], [102, 10]]);
  const short = market(0.001, [[98, 10]], [[100, 10]]);
  const costs = estimateRadarCosts(440, 'lighter', 'qfex', [long, short]);
  assert.equal(costs.quantity, '2');
  assert.deepEqual(costs.legs.map(leg => [leg.buyNotional, leg.sellNotional, leg.spread, leg.slippage, leg.takerRate]), [
    [203, 197, 4, 2, 0],
    [200, 196, 4, 0, 0.001],
  ]);
  assert.ok(Math.abs(costs.platformFee - 796 * 0.0003) < 1e-12);
});

test('leaves unknown fees unpriced and rejects shallow closing depth', () => {
  const long = market(undefined, [[99, 4]], [[101, 4]]);
  const short = market(undefined, [[99, 4]], [[101, 4]]);
  assert.equal(estimateRadarCosts(400, 'tradexyz', 'unpriced', [long, short]).legs[0].takerRate, null);
  long.bids = positiveLevels([[99, 0.5]]);
  assert.throws(() => estimateRadarCosts(400, 'tradexyz', 'unpriced', [long, short]), /order book/i);
});

test('projects historical carry over the requested hold and deducts Bullet funding fees', () => {
  const cost = { platformFee: 0.6, legs: [
    { venue: 'bullet', fundingNotional: 500, buyNotional: 500, sellNotional: 499, spread: 0.6, slippage: 0.4 },
    { venue: 'reya', fundingNotional: 500, buyNotional: 501, sellNotional: 500, spread: 0.8, slippage: 0.2 },
  ] };
  const row = { long: { total: -0.002, absoluteTotal: 0.006 }, short: { total: 0.008, absoluteTotal: 0.01 } };
  const scenario = { hours: 48, historyMs: 96 * 3_600_000 };
  const out = projectFundingNet(cost, row, scenario, [0, 0.001]);
  assert.equal(out.funding, 2.5);
  assert.equal(out.fundingFees, 0.075);
  assert.equal(out.venueFees, 1.0010000000000001);
  assert.ok(Math.abs(out.net - (-1.176)) < 1e-12);
  assert.equal(projectFundingNet(cost, row, scenario, [null, 0.001]).net, null);
});

test('caps the matched maximum at the shallowest of all four fills', () => {
  const long = market(0, [[100, 8]], [[101, 5], [102, 12]]);
  const short = market(0, [[100, 9]], [[101, 10]]);
  long.step = dec(2);
  short.step = dec(3);
  assert.deepEqual(estimateRadarCosts(1400, 'lighter', 'qfex', [long, short], 25).maxSize,
    { quantity: '0', usdPerLeg: 0 });
  const wider = estimateRadarCosts(1400, 'lighter', 'qfex', [long, short], 100);
  assert.equal(wider.quantity, '6');
  assert.deepEqual(wider.maxSize, { quantity: '6', usdPerLeg: 607 });
});

test('distinguishes unsupported markets from live book failures and size limits', async () => {
  const read = createRadarCostReader({
    lighter: { market: async () => market(0, [[99, 10]], [[101, 10]]) },
    ondo: { market: async () => { throw new Error('Should not be requested for BTC'); } },
    reya: { market: async () => { throw new Error('Venue timed out'); } },
  });
  const input = { asset: 'BTC', long: 'lighter', capital: 1000, slippageBps: 25 };
  assert.equal((await read({ ...input, short: 'ondo' })).code, 'unsupported_market');
  assert.equal((await read({ ...input, short: 'reya' })).code, 'order_book_unavailable');

  const shallow = market(0, [[99, 1]], [[101, 1]]);
  assert.equal(estimateRadarCosts(1000, 'lighter', 'reya', [shallow, shallow], 25).code, 'size_unavailable');
});
