import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import test from 'node:test';
import { dec, positiveLevels } from './book.js';
import { makerQuotes, marketMakingService } from './marketMaking.js';
import { tradingStore } from './store.js';

const input = { asset: 'GOLD', orderUsd: 25, inventoryUsd: 75, distanceBps: 15, refreshSeconds: 10, durationMinutes: 2 };
const owner = 'did:privy:maker-test';
const marketAt = time => ({
  marketId: 100001, symbol: 'xyz:GOLD', bids: positiveLevels([[99, 10]]), asks: positiveLevels([[101, 10]]),
  step: dec('0.01'), minimum: dec('0.01'), priceLimit: cap => cap, time,
});

test('quotes both sides passively and suppresses the side that could breach the inventory limit', () => {
  const time = Date.now();
  const market = marketAt(time);
  const flat = makerQuotes(market, input, dec(0), dec('0.75'), time);
  assert.deepEqual(flat.legs.map(leg => [leg.side, leg.price, leg.quantity]), [
    ['buy', '99', '0.25'], ['sell', '101', '0.24'],
  ]);
  const capped = makerQuotes(market, input, dec('0.75'), dec('0.75'), time);
  assert.deepEqual(capped.legs.map(leg => leg.side), ['sell']);
  assert.throws(() => makerQuotes(market, input, dec(0), dec('0.75'), time + 6000), /stale/);
});

function fixture() {
  let time = Date.now();
  let reject = false;
  let orderStatus = 'canceled';
  let working = [];
  const placements = [], cancellations = [];
  const store = tradingStore(':memory:', randomBytes(32), 'mainnet');
  store.putConnection(owner, 'tradexyz', 'account-1', { agentKey: 'fixture' });
  const adapter = {
    validate: async connection => connection.account,
    makerState: async () => ({ size: '0', openOrders: working.length > 0, available: '1000', working }),
    placeMaker: async (_, quotes, expires) => {
      const persisted = store.listAutomation(owner)[0].quotes;
      assert.deepEqual(persisted, quotes);
      assert.ok(expires > time);
      placements.push(quotes);
      if (reject) throw new Error('ambiguous');
    },
    cancelMaker: async (_, quotes) => cancellations.push(quotes.map(quote => quote.id)),
    makerStatus: async () => orderStatus,
  };
  const service = marketMakingService(store, adapter, async () => marketAt(time), true, () => time);
  return {
    service, placements, cancellations, store,
    advance: async id => service.advance(owner, store.getAutomation(owner, id)),
    change: (status, shouldReject, elapsed = 0) => { orderStatus = status; reject = shouldReject; time += elapsed; },
    showWorking: () => { working = placements.at(-1).map(quote => ({ cloid: quote.id, sz: quote.quantity })); },
  };
}

test('persists both client IDs before sending and stops only after cancellation is confirmed', async () => {
  const t = fixture();
  const job = await t.service.start(owner, input);
  await assert.rejects(t.service.start(owner, input), /Stop the existing bot/);
  await t.advance(job.id);
  assert.equal(t.placements.length, 1);
  await t.service.stop(owner, job.id);
  t.change('open', false);
  assert.equal((await t.advance(job.id)).status, 'cleanup');
  t.change('canceled', false, 5_000);
  const stopped = await t.advance(job.id);
  assert.equal(stopped.status, 'stopped');
  assert.equal(stopped.nextAt, null);
  assert.equal(t.placements.length, 1);
  assert.deepEqual(t.cancellations[0], t.placements[0].map(quote => quote.id));
});

test('an ambiguous submission stays in cleanup and cannot stack a second batch', async () => {
  const t = fixture();
  const job = await t.service.start(owner, input);
  t.change('unknownOid', true);
  assert.equal((await t.advance(job.id)).status, 'cleanup');
  t.change('unknownOid', false, 6_000);
  assert.equal((await t.advance(job.id)).status, 'cleanup');
  t.change('unknownOid', false, 15_000);
  assert.equal((await t.advance(job.id)).status, 'stopped');
  assert.equal(t.placements.length, 1);
});

test('keeps confirmed resting orders when price and size are unchanged', async () => {
  const t = fixture();
  const job = await t.service.start(owner, input);
  await t.advance(job.id);
  t.showWorking();
  t.change('open', false, 10_000);
  const unchanged = await t.advance(job.id);
  assert.equal(unchanged.status, 'quoting');
  assert.equal(t.placements.length, 1);
  assert.equal(t.cancellations.length, 0);
});
