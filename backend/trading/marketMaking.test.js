import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import test from 'node:test';
import { dec, positiveLevels } from './book.js';
import { makerQuotes, marketMakingService } from './marketMaking.js';
import { sameRestingOrders } from './restingOrders.js';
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
    makerStatus: async () => orderStatus === 'canceled' ? { status: orderStatus, filled: '0' } : orderStatus,
  };
  const service = marketMakingService(store, { tradexyz: adapter }, async () => marketAt(time), true, () => time);
  return {
    service, placements, cancellations, store,
    advance: async id => service.advance(owner, store.getAutomation(owner, id)),
    change: (status, shouldReject, elapsed = 0) => { orderStatus = status; reject = shouldReject; time += elapsed; },
    showWorking: () => { working = placements.at(-1).map(quote => ({ cloid: quote.id, sz: quote.quantity, side: quote.side === 'buy' ? 'B' : 'A', limitPx: quote.price })); },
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

test('ladder divides the side budget and tilts toward reducing inventory as volatility rises', () => {
  const time = Date.now();
  const market = { ...marketAt(time), bids: positiveLevels([[99.99, 2]]), asks: positiveLevels([[100.01, 2]]) };
  const config = { ...input, orderUsd: 48, levels: 3, mid: 98, smart: true, balance: true };
  const plan = makerQuotes(market, config, dec('0.25'), '0.75', time);
  assert.ok(Number(plan.distance) > input.distanceBps);
  assert.equal(plan.legs.length, 6);
  assert.ok(100 - Number(plan.legs[0].price) > Number(plan.legs[1].price) - 100);
  for (const side of ['buy', 'sell']) {
    const legs = plan.legs.filter(q => q.side === side);
    assert.ok(legs.reduce((total, q) => total + q.price * q.quantity, 0) <= 48);
    if (side === 'buy') assert.ok(legs.reduce((total, q) => total + Number(q.quantity), 0) <= 0.5);
  }
});

function venueFixture(venue) {
  const store = tradingStore(':memory:', randomBytes(32), 'mainnet');
  store.putConnection(owner, venue, 'shared', { key: 'pair-credential' });
  const posted = [], closed = [], cancelled = [];
  const put = store.putAutomation.bind(store);
  store.putAutomation = (...args) => { control.writes++; return put(...args); };
  const control = { writes: 0, size: '0', fill: '0', pending: false, mid: 100 };
  const adapter = {
    validate: async c => { assert.equal(c.key, 'pair-credential'); return c.account; },
    makerState: async (_, market, inspect) => ({
      size: control.size, available: '1000', openOrders: Boolean(inspect && control.working),
      working: inspect ? control.working : undefined,
    }),
    postQuote: async (_, q) => {
      assert.equal(store.listAutomation(owner)[0].quotes.at(-1).id, q.id);
      posted.push(q);
      return q.id;
    },
    cancelQuote: async (_, q) => cancelled.push(q.id),
    settledQuote: async (_, q) => !cancelled.includes(q.id) ? undefined : q.side === 'buy' ? control.fill : control.pending ? undefined : '0',
    submit: async (_, leg, reduce) => {
      assert.equal(reduce, true);
      closed.push(leg);
      control.size = '0';
      return { size: leg.quantity, price: leg.limit };
    },
  };
  const service = marketMakingService(store, { [venue]: adapter }, async (_, selected) => {
    assert.equal(selected, venue);
    return { ...marketAt(Date.now()), symbol: 'NVDA', tick: dec(1), bids: positiveLevels([[control.mid - 1, 2]]),
      asks: positiveLevels([[control.mid + 1, 2]]) };
  }, true);
  return { control, posted, closed, cancelled,
    start: options => service.start(owner, { ...input, asset: 'NVDA', venue, ...options }),
    stop: id => service.stop(owner, id),
    advance: id => service.advance(owner, store.getAutomation(owner, id)) };
}

function openRows(q) {
  const { id, side, symbol, marketId, price, quantity } = q;
  const buy = side === 'buy';
  const short = Number.parseInt(id.slice(0, 12), 16);
  const long = BigInt('0x' + id.slice(0, 16)).toString();
  return {
    risex: { client_order_id: long, order_id: id, market_id: marketId, side: buy ? 0 : 1, post_only: true,
      size_steps: dec(quantity).mul(100).toNumber(), price_ticks: Number(price) },
    arcus: { clientId: id, orderId: id, marketId, side: side.toUpperCase(), price, remainingSize: quantity },
    lighter: { client_order_index: short, market_index: marketId, is_ask: !buy, price, remaining_base_amount: quantity },
    ondo: { clientOrderId: id, market: symbol, side, price, size: quantity, filledSize: '0' },
    bullet: { clientOrderId: String(short), symbol, side: side.toUpperCase(), price, origQty: quantity, executedQty: '0' },
    txflow: { cloid: id, coin: symbol, side: buy ? 'B' : 'A', limitPx: price, sz: quantity },
    decibel: { client_order_id: id, market: marketId, is_buy: buy, price: Number(price), remaining_size: Number(quantity) },
    reya: { clientOrderId: long, orderId: id, symbol, side: buy ? 'B' : 'A', limitPx: price, qty: quantity, cumQty: '0' },
    qfex: { client_order_id: id, order_id: id, symbol, side: side.toUpperCase(), price, quantity_remaining: quantity },
  };
}

for (const venue of ['risex', 'arcus', 'lighter', 'ondo', 'bullet', 'txflow', 'decibel', 'reya', 'qfex']) {
  test(venue + ' keeps verified orders with a single scheduling write and rejects changed or duplicate orders', async () => {
    const t = venueFixture(venue);
    const { id } = await t.start();
    const job = await t.advance(id);
    const rows = job.quotes.map(q => openRows(q)[venue]).reverse();
    t.control.working = rows;
    t.control.writes = 0;
    const kept = await t.advance(id);
    assert.deepEqual(kept.quotes, job.quotes);
    assert.equal(t.posted.length, 2);
    assert.equal(t.cancelled.length, 0);
    assert.equal(t.control.writes, 1);
    const market = { marketId: job.marketId, tick: dec(1), step: dec('0.01'), symbol: job.symbol };
    const check = working => sameRestingOrders(job, market, { working, openOrders: true });
    assert.equal(check([rows[0], rows[0]]), false);
    assert.equal(check(rows.slice(1)), false);
    const original = job.quotes[0];
    for (const change of [{ quantity: '0.01' }, { price: '98' }, { side: 'sell' }, { id: 'f'.repeat(32) }]) {
      assert.equal(check([rows[0], openRows({ ...original, ...change })[venue]]), false);
    }
    t.control.writes = 0;
    t.control.mid += 1;
    await t.advance(id);
    assert.equal(t.cancelled.length, 2);
    assert.equal(t.posted.length, 4);
    assert.equal(t.control.writes, 4);
  });

  test(venue + ' winds down only a reconciled partial maker fill', async () => {
    const t = venueFixture(venue);
    const { id } = await t.start({ windDown: true });
    await t.advance(id);
    Object.assign(t.control, { size: '0.1', fill: '0.1', pending: true });
    await t.stop(id);
    assert.equal((await t.advance(id)).status, 'cleanup');
    assert.equal(t.closed.length, 0);
    t.control.pending = false;
    const result = await t.advance(id);
    assert.equal(result.status, 'stopped');
    assert.equal(result.inventory, '0');
    assert.deepEqual(t.closed.map(l => [l.side, l.quantity]), [['sell', '0.1']]);
  });

  test(venue + ' routes maker orders through the saved pair connection', async () => {
    const t = venueFixture(venue);
    const { id } = await t.start();
    assert.equal((await t.advance(id)).status, 'quoting');
    assert.equal(t.posted.length, 2);
    await t.stop(id);
    assert.equal((await t.advance(id)).status, 'stopped');
    assert.deepEqual(t.cancelled, t.posted.map(q => q.id));
  });
}

test('loss limit cancels and winds down only the reconciled fill without double counting on retry', async () => {
  const t = venueFixture('ondo');
  const { id } = await t.start({ windDown: true, stopUsd: 0.5 });
  await t.advance(id);
  Object.assign(t.control, { size: '0.1', fill: '0.1', pending: true, mid: 90 });
  assert.equal((await t.advance(id)).status, 'checking');
  assert.equal(t.closed.length, 0);
  t.control.pending = false;
  const result = await t.advance(id);
  assert.equal(result.lossTriggered, true);
  assert.equal(result.status, 'stopped');
  assert.equal(result.inventory, '0');
  assert.equal(result.makerVolume, '9.9');
  assert.ok(Number(result.fees) > 0);
  assert.ok(Number(result.pnl) < -0.5);
  assert.equal(t.closed[0].quantity, '0.1');
  assert.equal(t.closed[0].side, 'sell');
  assert.equal(t.posted.length, 2);
});

test('external changes prevent a reduce-only exit and new quotes', async () => {
  const t = venueFixture('reya');
  const { id } = await t.start({ windDown: true });
  await t.advance(id);
  Object.assign(t.control, { size: '0.2', fill: '0.1' });
  await t.stop(id);
  assert.equal((await t.advance(id)).status, 'paused');
  assert.equal(t.closed.length, 0);
  assert.equal(t.posted.length, 2);
});

test('retains six quotes in any order and still clears all levels on stop', async () => {
  const t = venueFixture('decibel');
  const { id } = await t.start({ levels: 3, distanceBps: 125, orderUsd: 60 });
  const job = await t.advance(id);
  assert.equal(job.quotes.length, 6);
  t.control.working = job.quotes.map(q => openRows(q).decibel).reverse();
  t.control.writes = 0;
  await t.advance(id);
  assert.equal(t.control.writes, 1);
  assert.equal(t.cancelled.length, 0);
  assert.equal(t.posted.length, 6);
  await t.stop(id);
  assert.equal((await t.advance(id)).status, 'stopped');
  assert.equal(t.cancelled.length, 6);
});

test('a partial fill even before the inventory update prevents retaining stale orders', async () => {
  const t = venueFixture('ondo');
  const { id } = await t.start();
  const job = await t.advance(id);
  t.control.working = job.quotes.map(q => openRows(q).ondo);
  t.control.working[0].filledSize = '0.1';
  t.control.fill = '0.1';
  const paused = await t.advance(id);
  assert.equal(paused.status, 'paused');
  assert.equal(paused.inventory, '0.1');
  assert.equal(t.cancelled.length, 2);
  assert.equal(t.posted.length, 2);
});

test('TradeXYZ missing fill details block replacement and Wind Down', async () => {
  const t = fixture();
  const job = await t.service.start(owner, input);
  await t.advance(job.id);
  await t.service.stop(owner, job.id);
  t.change('filled', false, 5000);
  const result = await t.advance(job.id);
  assert.equal(result.status, 'cleanup');
  assert.equal(result.inventory, '0');
  assert.equal(t.placements.length, 1);
});
