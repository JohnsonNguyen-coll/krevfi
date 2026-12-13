import assert from 'node:assert/strict';
import test from 'node:test';
import { randomBytes } from 'node:crypto';
import { decodeOrderBook } from './orderBookStream.js';
import { dec, positiveLevels } from './book.js';
import { pairService } from './pairs.js';
import { automationService } from './automation.js';
import { tradingStore } from './store.js';

const owner = 'did:privy:tester';

function setup({ venues = ['qfex', 'tradexyz'], failVenue, enabled = true, openingBook, orderBooks, beforeAccount, beforeMarket, beforeSubmit, fillSize } = {}) {
  const store = tradingStore(':memory:', randomBytes(32), 'testnet');
  const sizes = Object.fromEntries(venues.map(venue => [venue, dec(0)]));
  const calls = [];
  const adapters = Object.fromEntries(Object.keys(sizes).map(venue => {
    store.putConnection(owner, venue, venue + '-account', { secret: 'test' });
    return [venue, {
      market: async (asset, liveBook) => {
        await beforeMarket?.(venue);
        return {
          symbol: asset, marketId: asset, time: Date.now(), step: dec('0.001'), minimum: dec('0.1'),
          bids: positiveLevels([['100', '10']]), asks: positiveLevels([['101', '10']]),
          priceLimit: cap => cap, ...openingBook?.(venue), ...await liveBook?.(),
        };
      },
      accountState: async () => {
        await beforeAccount?.(venue);
        return { size: sizes[venue], openOrders: false, available: '2000', takerFee: null };
      },
      submit: async (connection, leg, reduceOnly, id) => {
        calls.push({ venue, reduceOnly, id, limit: leg.limit, quantity: leg.quantity });
        if (!reduceOnly && venue === failVenue) throw new Error('order response timed out');
        await beforeSubmit?.(venue, reduceOnly);
        const fill = dec(fillSize?.(venue, leg, reduceOnly) ?? leg.quantity);
        const change = leg.side === 'buy' ? fill : fill.negated();
        sizes[venue] = sizes[venue].plus(change);
        return { size: change.abs().toFixed(), id };
      },
    }];
  }));
  const service = pairService(store, adapters, enabled, orderBooks);
  const review = () => service.quote(owner, { asset: 'NVDA', long: venues[1], short: venues[0], notional: 400, slippageBps: 25 });
  async function refreshAfterVenueLag(position) {
    position.attempt.time -= 12001;
    store.putPosition(owner, position);
    return service.refresh(owner, position.id);
  }
  return { store, service, review, calls, refreshAfterVenueLag, newService: () => pairService(store, adapters, enabled, orderBooks),
    setVenueSize: (venue, size) => { sizes[venue] = dec(size); } };
}

test('opens equal units and closes both legs with reduce-only orders', async () => {
  const { service, review, calls, refreshAfterVenueLag } = setup();
  const quote = await review();
  assert.equal(quote.legs[0].quantity, quote.legs[1].quantity);
  assert.equal(quote.entrySpread.estimated, quote.legs[0].quantity);
  assert.ok(dec(quote.entrySpread.worst).gt(quote.entrySpread.estimated));
  await assert.rejects(service.execute('did:privy:other', quote.id), /Quote expired/);
  const result = await service.execute(owner, quote.id);
  await assert.rejects(service.execute(owner, quote.id), /Quote expired/);
  assert.equal(calls.length, 2);
  assert.equal(result.status, 'open');
  const open = await refreshAfterVenueLag(result);
  assert.equal(open.status, 'open');
  const closeQuote = await service.quote(owner, { positionId: open.id, slippageBps: 25 });
  const close = await service.execute(owner, closeQuote.id);
  assert.ok(calls.slice(2).every(call => call.reduceOnly));
  assert.equal(close.status, 'closed');
  assert.equal((await refreshAfterVenueLag(close)).status, 'closed');
});

test('consumes a persisted quote once across independent pair services', async () => {
  const { service, newService, review, calls } = setup();
  const quote = await review();
  const attempts = await Promise.allSettled([
    service.execute(owner, quote.id), newService().execute(owner, quote.id),
  ]);
  assert.equal(attempts.filter(attempt => attempt.status === 'fulfilled').length, 1);
  assert.match(attempts.find(attempt => attempt.status === 'rejected').reason.message, /Quote expired/);
  assert.equal(calls.length, 2);
});

test('preserves single-leg exposure on an unknown order and quotes a close for the observed leg', async () => {
  const { service, review, calls, refreshAfterVenueLag } = setup({ failVenue: 'qfex' });
  const quote = await review();
  const result = await service.execute(owner, quote.id);
  const attention = await refreshAfterVenueLag(result);
  assert.equal(attention.status, 'needs_attention');
  await assert.rejects(review(), /active pair/);
  assert.equal(calls.length, 2);
  const close = await service.quote(owner, { positionId: attention.id, slippageBps: 25 });
  assert.deepEqual(close.legs.map(leg => [leg.venue, leg.side]), [['tradexyz', 'sell']]);
});

test('a matching venue snapshot cannot confirm an opening with an unresolved order', async () => {
  const { service, review, refreshAfterVenueLag, setVenueSize } = setup({ failVenue: 'qfex' });
  const quote = await review();
  const result = await service.execute(owner, quote.id);
  setVenueSize('qfex', dec(quote.legs[1].quantity).negated());
  const refreshed = await refreshAfterVenueLag(result);
  assert.equal(refreshed.status, 'needs_attention');
  assert.equal(refreshed.attempt.orders[1].status, 'unknown');
  assert.deepEqual(refreshed.sizes, [quote.legs[0].quantity, '-' + quote.legs[1].quantity]);
});

test('a known pair closed manually on both venues clears after refresh', async () => {
  const { service, review, refreshAfterVenueLag, setVenueSize } = setup();
  const entry = await review();
  const open = await service.execute(owner, entry.id);
  setVenueSize('tradexyz', '0');
  setVenueSize('qfex', '0');
  assert.equal((await refreshAfterVenueLag(open)).status, 'closed');
  assert.ok((await review()).id);
});

test('Wind Down closes 0.06 on both legs and leaves the extra 0.02 at the venue', async () => {
  const { service, review, calls, setVenueSize } = setup({
    fillSize: (venue, leg, closing) => closing ? undefined : '0.06',
  });
  const entry = await review();
  const open = await service.execute(owner, entry.id);
  setVenueSize('tradexyz', '0.08');
  const closing = await service.quote(owner, { positionId: open.id, slippageBps: 25 });
  assert.deepEqual(closing.legs.map(leg => leg.quantity), ['0.06', '0.06']);
  assert.deepEqual(closing.outside, [{ venue: 'tradexyz', quantity: '0.02' }]);
  const result = await service.execute(owner, closing.id);
  assert.equal(result.status, 'closed');
  assert.deepEqual(result.sizes, ['0.02', '0']);
  assert.deepEqual(result.closeCaps, ['0', '0']);
  assert.ok(calls.slice(2).every(call => call.reduceOnly && call.quantity === '0.06'));
  assert.equal(calls.length, 4);
});

test('Wind Down requires a new quote if the outside position changes after review', async () => {
  const { service, review, calls, setVenueSize } = setup({
    fillSize: (venue, leg, closing) => closing ? undefined : '0.06',
  });
  const entry = await review();
  const open = await service.execute(owner, entry.id);
  setVenueSize('tradexyz', '0.08');
  const closing = await service.quote(owner, { positionId: open.id, slippageBps: 25 });
  setVenueSize('tradexyz', '0.07');
  await assert.rejects(service.execute(owner, closing.id), /Position size changed/);
  assert.equal(calls.length, 2);
});

test('disabled submission cannot call a venue', async () => {
  const { service, review, calls } = setup({ enabled: false });
  const quote = await review();
  await assert.rejects(service.execute(owner, quote.id), /disabled/);
  assert.equal(calls.length, 0);
});

test('an open quote expires when the connected trading account changes', async () => {
  const { store, service, review, calls } = setup();
  const quote = await review();
  store.putConnection(owner, 'qfex', 'replacement-account', { secret: 'test' });
  await assert.rejects(service.execute(owner, quote.id), /venue account changed/);
  assert.equal(calls.length, 0);
});

test('connection ownership is scoped by venue and an account can only belong to one user', () => {
  const { store } = setup();
  assert.equal(store.getConnection(owner, 'qfex').secret, 'test');
  assert.equal(store.getConnection('did:privy:other', 'qfex'), undefined);
  assert.throws(() => store.putConnection('did:privy:other', 'qfex', 'qfex-account', { secret: 'test' }), /UNIQUE/);
});

test('opening submits neither leg if a fresh price exceeds the confirmed limit', async () => {
  let repriced = false;
  const { service, review, calls } = setup({
    openingBook: venue => repriced && venue === 'tradexyz'
      ? { asks: positiveLevels([['102', '10']]) } : undefined,
  });
  const quote = await review();
  repriced = true;
  await assert.rejects(service.execute(owner, quote.id), /cannot fill the requested size within the price limit/);
  assert.equal(calls.length, 0);
});

test('opening rejects an order book more than five seconds old at confirmation', async () => {
  let stale = false;
  const { service, review, calls } = setup({
    openingBook: venue => stale && venue === 'qfex' ? { time: Date.now() - 5_100 } : undefined,
  });
  const quote = await review();
  stale = true;
  await assert.rejects(service.execute(owner, quote.id), /order book is stale/);
  assert.equal(calls.length, 0);
});

test('uses a newer WebSocket book before submitting either leg', async () => {
  const warmed = [];
  const reads = [];
  const streamedBook = {
    time: Date.now() + 100, bids: positiveLevels([['98', '10']]), asks: positiveLevels([['99', '10']]),
  };
  const { service, review, calls } = setup({
    orderBooks: {
      warm: venue => warmed.push(venue),
      read: venue => { reads.push(venue); },
      latest: venue => venue === 'qfex' ? streamedBook : undefined,
    },
  });
  const quote = await review();
  assert.deepEqual(warmed, ['tradexyz', 'qfex']);
  await assert.rejects(service.execute(owner, quote.id), /cannot fill the requested size/);
  assert.deepEqual(reads.sort(), ['qfex', 'tradexyz']);
  assert.equal(calls.length, 0);
});

test('checks both books while accounts are loading and submits both legs without waiting for either fill', async () => {
  let checking = false;
  const account = Promise.withResolvers();
  const fill = Promise.withResolvers();
  const entered = [];
  const { store, service, review, calls } = setup({
    beforeAccount: () => checking ? account.promise : undefined,
    beforeMarket: venue => { if (checking) entered.push(venue); },
    beforeSubmit: venue => venue === 'tradexyz' ? fill.promise : undefined,
  });
  const quote = await review();
  checking = true;
  const execution = service.execute(owner, quote.id);
  try {
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(entered.sort(), ['qfex', 'tradexyz']);
    assert.equal(calls.length, 0);
    account.resolve();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(calls.length, 2);
    const [opening] = store.listPositions(owner);
    assert.equal(opening.status, 'opening');
    assert.deepEqual(opening.attempt.orders.map(order => order.status), ['unknown', 'confirmed']);
  } finally {
    account.resolve();
    fill.resolve();
    await execution;
  }
  assert.equal((await execution).status, 'open');
});

test('reports a confirmed one-sided fill immediately without retrying or exceeding the hedge size', async () => {
  const { service, review, calls } = setup({ fillSize: venue => venue === 'qfex' ? '0' : undefined });
  const quote = await review();
  const result = await service.execute(owner, quote.id);
  assert.equal(result.status, 'needs_attention');
  assert.deepEqual(result.sizes, [quote.legs[0].quantity, '0']);
  const close = await service.quote(owner, { positionId: result.id, slippageBps: 25 });
  assert.equal(close.legs.length, 1);
  assert.equal((await service.execute(owner, close.id)).status, 'closed');
  assert.deepEqual(calls.map(call => [call.venue, call.reduceOnly]), [
    ['tradexyz', false], ['qfex', false], ['tradexyz', true],
  ]);
});

async function windDown(service, review) {
  const entry = await review();
  const open = await service.execute(owner, entry.id);
  const closeQuote = await service.quote(owner, { positionId: open.id, slippageBps: 25 });
  return { closeQuote, position: await service.execute(owner, closeQuote.id) };
}

test('Wind Down closes only the confirmed remainder at the original price limit', async () => {
  let shortCloses = 0;
  const { service, review, calls, store } = setup({
    fillSize: (venue, leg, closing) => {
      if (closing && venue === 'qfex' && ++shortCloses === 1) return '1';
    },
  });
  const { closeQuote, position } = await windDown(service, review);
  const original = closeQuote.legs.find(leg => leg.venue === 'qfex');
  const retry = calls.at(-1);
  assert.equal(position.status, 'closed');
  assert.equal(calls.length, 5);
  assert.equal(retry.venue, 'qfex');
  assert.equal(retry.reduceOnly, true);
  assert.equal(retry.limit, original.limit);
  assert.equal(retry.quantity, dec(original.quantity).minus(1).toFixed());
  assert.notEqual(retry.id, calls.at(-2).id);
  assert.equal(store.getPosition(owner, position.id).attempt.orders.at(-1).followUp, true);
});

test('Wind Down follow-up fills only the remaining managed size when the venue holds extra', async () => {
  let longCloses = 0;
  const { service, review, calls, setVenueSize } = setup({
    fillSize: (venue, leg, closing) => {
      if (!closing) return '0.06';
      if (venue === 'tradexyz' && ++longCloses === 1) return '0.04';
    },
  });
  const entry = await review();
  const open = await service.execute(owner, entry.id);
  setVenueSize('tradexyz', '0.08');
  const closing = await service.quote(owner, { positionId: open.id, slippageBps: 25 });
  const result = await service.execute(owner, closing.id);
  const order = calls.at(-1);
  assert.equal(calls.length, 5);
  assert.equal(order.venue, 'tradexyz');
  assert.equal(order.quantity, '0.02');
  assert.equal(order.limit, closing.legs[0].limit);
  assert.equal(order.reduceOnly, true);
  assert.deepEqual(result.sizes, ['0.02', '0']);
  assert.deepEqual(result.closeCaps, ['0', '0']);
  assert.equal(result.status, 'closed');
});

test('Wind Down preserves the original limit when the remaining book moves beyond it', async () => {
  let repriced = false;
  const { service, review, calls } = setup({
    openingBook: venue => repriced && venue === 'qfex' ? { asks: positiveLevels([['102', '10']]) } : undefined,
    fillSize: (venue, leg, closing) => {
      if (closing && venue === 'qfex') {
        repriced = true;
        return '0';
      }
    },
  });
  const { position } = await windDown(service, review);
  assert.equal(position.status, 'needs_attention');
  assert.equal(position.attempt.autoClose, 'skipped');
  assert.equal(calls.length, 4);
});

test('Wind Down does not resubmit an uncertain close', async () => {
  const { service, review, calls } = setup({
    beforeSubmit: (venue, closing) => {
      if (closing && venue === 'qfex') throw new Error('close response timed out');
    },
  });
  const { position } = await windDown(service, review);
  assert.equal(position.status, 'closing');
  assert.equal(position.attempt.orders.find(order => order.venue === 'qfex').status, 'unknown');
  assert.equal(calls.length, 4);
});

test('Wind Down stops after one follow-up if the remainder still does not fill', async () => {
  const { service, review, calls } = setup({
    fillSize: (venue, leg, closing) => closing && venue === 'qfex' ? '0' : undefined,
  });
  const { position } = await windDown(service, review);
  assert.equal(position.status, 'needs_attention');
  assert.equal(position.attempt.orders.at(-1).followUp, true);
  assert.equal(calls.length, 5);
});

async function scheduledBot(options) {
  const { service, store, calls, setVenueSize, refreshAfterVenueLag } = setup(options);
  let clock = Date.now();
  const automation = automationService(store, service, true, () => clock);
  const quote = await service.quote(owner, {
    asset: 'NVDA', long: 'tradexyz', short: 'qfex', notional: 400, slippageBps: 25,
    automation: { holdMinutes: 5, reopenMinutes: 2 },
  });
  const job = await automation.start(owner, quote.id);
  return { automation, job, store, calls, service, setVenueSize, refreshAfterVenueLag, setTime: value => { clock = value; } };
}

test('Automatic holds, winds down and reopens the same pair on its saved schedule', async () => {
  const { automation, job, store, setTime, calls } = await scheduledBot();
  assert.equal(job.status, 'holding');
  assert.deepEqual(store.listDueAutomation(job.nextAt - 1), []);
  assert.equal(await automation.advance(owner, job.id), undefined);
  setTime(job.nextAt);
  assert.deepEqual(store.listDueAutomation(job.nextAt).map(row => row.id), [job.id]);
  const waiting = await automation.advance(owner, job.id);
  assert.equal(waiting.status, 'waiting');
  assert.equal(waiting.nextAt - job.nextAt, 120_000);
  assert.equal(store.getPosition(owner, job.positionId).status, 'closed');

  // A replica can recover an interrupted transition after an already-confirmed close.
  store.putAutomation(owner, { ...waiting, status: 'closing', nextAt: job.nextAt });
  const recovered = await automation.advance(owner, job.id);
  assert.equal(recovered.status, 'waiting');
  assert.equal(calls.length, 4);
  setTime(recovered.nextAt);
  const reopened = await automation.advance(owner, job.id);
  assert.equal(reopened.status, 'holding');
  assert.notEqual(reopened.positionId, job.positionId);
  assert.equal(calls.length, 6);
});

test('Automatic pauses when the next entry spread exceeds the approved spread', async () => {
  let repriced = false;
  const { automation, job, setTime, calls } = await scheduledBot({
    openingBook: venue => repriced && venue === 'tradexyz'
      ? { bids: positiveLevels([['101', '10']]), asks: positiveLevels([['102', '10']]) } : undefined,
  });
  setTime(job.nextAt);
  const waiting = await automation.advance(owner, job.id);
  assert.equal(waiting.status, 'waiting');
  setTime(waiting.nextAt);
  repriced = true;
  const paused = await automation.advance(owner, job.id);
  assert.equal(paused.status, 'paused');
  assert.match(paused.note, /spread exceeds/);
  assert.equal(calls.length, 4);
});

test('an existing Automatic bot can close and pauses before reopening without a spread limit', async () => {
  const { automation, job, store, setTime, calls } = await scheduledBot();
  delete job.entrySpreadLimitBps;
  store.putAutomation(owner, job);
  setTime(job.nextAt);
  const waiting = await automation.advance(owner, job.id);
  assert.equal(waiting.status, 'waiting');
  setTime(waiting.nextAt);
  assert.equal((await automation.advance(owner, job.id)).status, 'paused');
  assert.equal(calls.length, 4);
});

test('Automatic winds down the pair and pauses before reopening if a separate venue position remains', async () => {
  const { automation, job, store, setTime, calls, setVenueSize, refreshAfterVenueLag } = await scheduledBot({
    fillSize: (venue, leg, closing) => closing ? undefined : '0.06',
  });
  setVenueSize('tradexyz', '0.08');
  assert.equal((await refreshAfterVenueLag(store.getPosition(owner, job.positionId))).status, 'needs_attention');
  setTime(job.nextAt);
  const paused = await automation.advance(owner, job.id);
  const position = store.getPosition(owner, job.positionId);
  assert.equal(position.status, 'closed');
  assert.deepEqual(position.sizes, ['0.02', '0']);
  assert.equal(paused.status, 'paused');
  assert.equal(paused.nextAt, null);
  assert.equal(calls.length, 4);
});

test('Automatic pauses on an uncertain close and does not reopen the pair', async () => {
  const { automation, job, setTime, calls } = await scheduledBot({
    beforeSubmit: (venue, close) => { if (venue === 'qfex' && close) throw new Error('unknown close'); },
  });
  setTime(job.nextAt);
  const paused = await automation.advance(owner, job.id);
  assert.equal(paused.status, 'paused');
  assert.equal(paused.nextAt, null);
  assert.equal(await automation.advance(owner, job.id), undefined);
  assert.equal(calls.length, 4);
});

test('Stop bot clears future orders and leaves the position available for Wind Down', async () => {
  const { automation, job, store, setTime, calls } = await scheduledBot();
  assert.equal((await automation.stop(owner, job.id)).status, 'stopped');
  setTime(job.nextAt);
  assert.equal(await automation.advance(owner, job.id), undefined);
  assert.equal(store.getPosition(owner, job.positionId).status, 'open');
  assert.equal(calls.length, 2);
});

test('Automatic pauses before using a replacement venue account', async () => {
  const { automation, job, store, setTime, calls } = await scheduledBot();
  store.putConnection(owner, 'qfex', 'different-account', { secret: 'test' });
  setTime(job.nextAt);
  assert.equal((await automation.advance(owner, job.id)).status, 'paused');
  assert.equal(calls.length, 2);
});

test('uses only fresh full RISEx order book snapshots for the requested market', () => {
  const now = 1_796_969_000_000;
  const contract = { marketId: 36 };
  const frame = {
    channel: 'orderbook',
    type: 'snapshot',
    market_id: '36',
    worker_timestamp: String((now - 100) * 1_000_000),
    data: { market_id: 36, bids: [{ price: '100', quantity: '2' }], asks: [{ price: '101', quantity: '3' }] },
  };
  assert.equal(decodeOrderBook('risex', contract, frame, now).asks[0][0].toString(), '101');
  assert.equal(decodeOrderBook('risex', contract, { ...frame, type: 'update' }, now), undefined);
  assert.equal(decodeOrderBook('risex', { marketId: 22 }, frame, now), undefined);
  assert.equal(decodeOrderBook('risex', contract, frame, now + 2_000), undefined);
});

for (const closing of [false, true]) test('rechecks both books after saving ' + (closing ? 'close' : 'open') + ' intent', async () => {
  let moved = false;
  const { store, service, review, calls } = setup({ orderBooks: {
    warm() {}, read() {},
    latest: venue => moved && venue === 'qfex' ? {
      time: Date.now() + 100, bids: positiveLevels([[80, 10]]), asks: positiveLevels([[120, 10]]),
    } : undefined,
  } });
  let quote = await review();
  if (closing) {
    const open = await service.execute(owner, quote.id);
    quote = await service.quote(owner, { positionId: open.id, slippageBps: 25 });
  }
  const save = store.putPosition;
  store.putPosition = (...args) => { save(...args); moved = true; };
  await assert.rejects(service.execute(owner, quote.id), /cannot fill/);
  assert.equal(calls.length, closing ? 2 : 0);
  assert.equal(store.listPositions(owner)[0].status, closing ? 'open' : 'no_fill');
});

test('rejects a changed lot before either leg is sent', async () => {
  let changed = false;
  const { service, review, calls } = setup({ openingBook: venue => changed && venue === 'qfex' ? { step: dec(1) } : {} });
  const quote = await review();
  changed = true;
  await assert.rejects(service.execute(owner, quote.id), /market changed/);
  assert.equal(calls.length, 0);
});

test('serializes confirmation writes even when the first database write is slow', async () => {
  const { store, service, review } = setup();
  const save = store.putPosition;
  let writing = false;
  store.putPosition = async (...args) => {
    assert.equal(writing, false);
    writing = true;
    await new Promise(resolve => setImmediate(resolve));
    save(...args);
    writing = false;
  };
  const result = await service.execute(owner, (await review()).id);
  assert.equal(result.status, 'open');
});

const venues = ['qfex', 'tradexyz', 'lighter', 'reya', 'decibel', 'bullet', 'ondo', 'arcus', 'risex', 'txflow'];
for (const [i, long] of venues.entries()) {
  const short = venues[(i + 1) % venues.length];
  test('paired service opens and reduces ' + long + ' long and ' + short + ' short', async () => {
    const { service, review, calls } = setup({ venues: [short, long] });
    const open = await service.execute(owner, (await review()).id);
    assert.equal(open.status, 'open');
    const close = await service.quote(owner, { positionId: open.id, slippageBps: 25 });
    assert.deepEqual(close.legs.map(l => [l.venue, l.side]), [[long, 'sell'], [short, 'buy']]);
    assert.equal((await service.execute(owner, close.id)).status, 'closed');
    assert.deepEqual(calls.map(c => c.reduceOnly), [false, false, true, true]);
  });
}
