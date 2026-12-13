import { randomBytes, randomUUID } from 'node:crypto';
import { referenceAssetsFor } from '../referenceMarkets.js';
import { dec, prepareLeg, sameQuantity, validateBook, walk } from './book.js';

const equities = ['NVDA', 'TSLA', 'AAPL', 'MSFT'];
const core = [...equities, 'BTC', 'ETH', 'SOL'];
const additionalEquities = ['AMZN', 'GOOGL', 'META', 'AMD', 'COIN', 'MSTR', 'NFLX', 'PLTR'];
const additionalCrypto = ['XRP', 'DOGE', 'BNB', 'HYPE', 'ADA', 'AVAX', 'LINK', 'SUI', 'APT', 'LTC', 'ZEC', 'UNI', 'AAVE'];
const equitiesOnThreeVenues = [
  'AAOI', 'AVGO', 'BABA', 'BE', 'CRCL', 'CRWV', 'HOOD', 'IBM',
  'INTC', 'IREN', 'LITE', 'MRVL', 'MU', 'NBIS', 'NET', 'NOW',
  'ORCL', 'RKLB', 'SNDK', 'TTWO',
];
const equitiesOnQfexAndTradeXyz = [
  'ARM', 'BB', 'COHR', 'COST', 'CRWD', 'GLW', 'HIMS', 'LLY',
  'LRCX', 'PANW', 'QCOM', 'RDDT', 'SMCI', 'WDC', 'ZM',
];
const equitiesOnLighterAndQfex = [
  'DELL', 'GME', 'MRNA',
];
const cryptoOnLighterAndTxFlow = [
  'ALGO', 'AXS', 'BCH', 'DOT', 'FIL', 'ICP', 'JTO', 'JUP',
  'OP', 'PENDLE', 'SEI', 'TIA', 'TRX', 'WIF', 'XLM',
];
const cryptoOnThreeVenues = [
  'ARB', 'ENA', 'INJ', 'NEAR', 'ONDO', 'STRK', 'TAO', 'WLD',
  'ZRO',
];
export const tradeAssets = {
  lighter: [...core, ...referenceAssetsFor('lighter'), ...additionalEquities, ...additionalCrypto,
    ...equitiesOnThreeVenues, ...equitiesOnLighterAndQfex, ...cryptoOnLighterAndTxFlow, ...cryptoOnThreeVenues],
  reya: [...core, 'AMZN', 'GOOGL', 'XRP', 'DOGE', 'BNB', 'HYPE', 'SUI', 'AAVE'],
  decibel: core,
  bullet: [...core, 'XRP', 'DOGE', 'HYPE', 'ZEC', 'UNI'],
  ondo: [...equities, ...referenceAssetsFor('ondo'), ...additionalEquities, 'XRP', 'BNB', 'HYPE', 'LINK', 'SUI', 'ZEC', 'AAVE'],
  qfex: [...equities, ...referenceAssetsFor('qfex'), ...additionalEquities, ...equitiesOnThreeVenues, ...equitiesOnQfexAndTradeXyz, ...equitiesOnLighterAndQfex],
  tradexyz: [...equities, ...referenceAssetsFor('tradexyz'), ...additionalEquities, ...equitiesOnThreeVenues, ...equitiesOnQfexAndTradeXyz],
  arcus: [...core, ...additionalEquities, 'XRP', 'DOGE', 'BNB', 'HYPE', 'ADA', 'AVAX', 'LINK', 'SUI', 'ZEC', 'UNI', 'AAVE', ...cryptoOnThreeVenues],
  risex: [...core, 'AMZN', 'GOOGL', 'META', 'AMD', 'MSTR', 'PLTR', 'XRP', 'DOGE', 'BNB', 'HYPE', 'LINK', 'ZEC', 'AAVE'],
  txflow: [...core, ...additionalEquities.filter(asset => asset !== 'NFLX'), ...additionalCrypto,
    ...cryptoOnLighterAndTxFlow, ...cryptoOnThreeVenues],
};
export const pairTradeAssetIds = new Set([...Map.groupBy(
  Object.values(tradeAssets).flatMap(symbols => [...new Set(symbols)]), symbol => symbol,
)].filter(([, listings]) => listings.length >= 2).map(([symbol]) => symbol));

export const active = position => !['closed', 'no_fill'].includes(position.status);
const orderId = () => randomBytes(16).toString('hex');
const closeFollowUpWindow = 15_000;
const sizeOf = state => {
  const size = dec(state.size);
  if (!size.isFinite()) throw new Error('Invalid venue position size.');
  return size;
};

export function pairService(store, adapters, ordersEnabled, orderBooks) {
  async function context(owner, asset, sideByVenue) {
    return Promise.all(sideByVenue.map(async leg => {
      const adapter = adapters[leg.venue];
      const connection = await store.getConnection(owner, leg.venue);
      if (!connection) throw new Error('Connect both venue accounts first.');
      const market = await adapter.market(asset);
      const state = await adapter.accountState(connection, market);
      return { ...leg, adapter, connection, market, state };
    }));
  }

  async function checkOpen(legs, asset, owner) {
    if ((await store.listAutomation(owner))
      .some(job => job.kind === 'market-making' && legs.some(leg => leg.venue === job.venue) && job.asset === asset && job.nextAt != null)) {
      throw new Error('Stop Market Making and clear its quotes before opening this pair.');
    }
    if ((await store.listActivePositions(owner)).some(row => row.asset === asset)) {
      throw new Error('This asset already has an active pair or an order awaiting reconciliation.');
    }
    for (const { state, market } of legs) {
      if (market.reduceOnly) throw new Error('A selected venue currently only accepts position reductions.');
      if (!sizeOf(state).isZero() || state.openOrders) {
        throw new Error('Both venue accounts must be flat with no open orders for this asset.');
      }
    }
  }

  function closeSizes(position, legs) {
    if (position.status === 'opening' || position.status === 'closing' || !active(position)) throw new Error('Refresh the pair first.');
    return legs.map(({ state }, index) => {
      const size = sizeOf(state);
      const openingLeg = position.legs[index];
      if (state.openOrders || (openingLeg.side === 'buy' ? size.lt(0) : size.gt(0))) {
        throw new Error('Venue positions or open orders no longer match this pair.');
      }
      const recent = position.attempt?.orders.every(order => order.status === 'confirmed') &&
        Date.now() - position.attempt.time < 12_000;
      if (recent && position.sizes && !size.eq(position.sizes[index]) &&
          !(position.attempt.action === 'open' && size.abs().gt(dec(position.sizes[index]).abs()))) {
        throw new Error('Venue position data is catching up to the confirmed fills. Try again shortly.');
      }
      const confirmedOpening = position.attempt?.action === 'open' && position.attempt.orders
        .find(order => order.venue === openingLeg.venue && order.status === 'confirmed');
      const managed = dec(position.closeCaps?.[index] ?? confirmedOpening?.size ?? openingLeg.quantity);
      return size.abs().gt(managed) ? managed : size.abs();
    });
  }

  function quoteLeg(leg, quantity, cap, reduceOnly = false) {
    const costs = prepareLeg(leg.market, leg.side, quantity, cap);
    if ((leg.market.maximum != null && dec(quantity).gt(leg.market.maximum)) ||
        (!reduceOnly && leg.market.minimumNotional != null && dec(quantity).mul(costs.limit).lt(leg.market.minimumNotional))) {
      throw new Error('The order is outside the venue’s allowed size or notional.');
    }
    return {
      venue: leg.venue, side: leg.side, quantity, symbol: leg.market.symbol, marketId: leg.market.marketId, ...costs,
      fee: leg.state.takerFee == null ? null : dec(costs.value).mul(leg.state.takerFee).toFixed(),
    };
  }

  function checkBuyingPower(contexts, legs) {
    for (const [index, leg] of legs.entries()) {
      const available = dec(contexts[index].state.available);
      const worst = dec(leg.quantity).mul(leg.limit).mul('1.01');
      if (!available.isFinite() || available.lt(worst)) throw new Error('Both venues need enough available collateral for the selected size.');
    }
  }

  async function getPosition(owner, id) {
    const position = await store.getPosition(owner, id);
    if (!position) throw new Error('Pair not found.');
    return position;
  }

  async function quote(owner, input, { background = false } = {}) {
    const action = input.positionId ? 'close' : 'open';
    const cap = input.slippageBps;
    if (!Number.isInteger(cap) || cap < 1 || cap > 200) throw new Error('Choose a slippage limit of 1 to 200 bps.');
    const position = action === 'close' ? await getPosition(owner, input.positionId) : null;
    const asset = position?.asset ?? input.asset;
    const sideByVenue = position ? position.legs.map(leg => ({
      venue: leg.venue, side: leg.side === 'buy' ? 'sell' : 'buy',
    })) : [{ venue: input.long, side: 'buy' }, { venue: input.short, side: 'sell' }];
    if (sideByVenue[0].venue === sideByVenue[1].venue ||
        sideByVenue.some(leg => !Object.hasOwn(adapters, leg.venue) || !tradeAssets[leg.venue].includes(asset))) {
      throw new Error('Choose two distinct venues that offer compatible order entry for this asset.');
    }
    const legs = await context(owner, asset, sideByVenue);
    let planned, venueSizes, outside;
    if (action === 'open') {
      const target = Number(input.notional);
      if (!Number.isFinite(target) || target <= 0 || target > 100_000) throw new Error('Enter a valid target notional.');
      legs.forEach(leg => validateBook(leg.market));
      await checkOpen(legs, asset, owner);
      const quantity = sameQuantity(target, legs[0].market, legs[1].market);
      planned = legs.map(leg => quoteLeg(leg, quantity, cap));
      checkBuyingPower(legs, planned);
    } else {
      const amounts = closeSizes(position, legs);
      venueSizes = {};
      outside = legs.flatMap((leg, index) => {
        const size = sizeOf(leg.state);
        venueSizes[leg.venue] = size.toFixed();
        const extra = size.abs().minus(amounts[index]);
        return extra.gt(0) ? [{ venue: leg.venue, quantity: extra.toFixed() }] : [];
      });
      planned = legs.flatMap((leg, index) => amounts[index].isZero() ? [] : [quoteLeg(leg, amounts[index].toFixed(), cap, true)]);
      if (!planned.length) throw new Error('No managed position remains. Refresh the pair to reconcile it.');
    }
    const now = Date.now();
    const value = {
      id: randomUUID(), asset, action, positionId: position?.id,
      legs: planned, slippageBps: cap, expires: now + 25_000,
    };
    if (action === 'close' && outside.length) value.outside = outside;
    if (action === 'open') {
      if (!background && input.automation) {
        const { holdMinutes, reopenMinutes } = input.automation;
        if (![holdMinutes, reopenMinutes].every(value => Number.isInteger(value) && value >= 1 && value <= 43_200)) {
          throw new Error('Choose a hold time and reopen delay between 1 minute and 30 days.');
        }
        value.automation = { holdMinutes, reopenMinutes, notional: Number(input.notional), long: input.long, short: input.short };
      }
      const [buy, sell] = planned;
      const limitGap = dec(buy.limit).minus(sell.limit);
      value.entrySpread = {
        estimated: dec(buy.average).minus(sell.average).mul(buy.quantity).toFixed(),
        worst: limitGap.mul(buy.quantity).toFixed(),
        worstBps: limitGap.mul(20_000).div(dec(buy.limit).plus(sell.limit)).toFixed(),
      };
    }
    for (const leg of planned) orderBooks?.warm(leg.venue, leg);
    await store.putQuote(background ? 'automation:' + owner : owner, { value, accounts: Object.fromEntries(legs.map(leg => [leg.venue, leg.connection.account])), venueSizes });
    return value;
  }

  async function reconcile(owner, position) {
    if (!active(position)) return position;
    try {
      if (position.attempt && Date.now() - position.attempt.time < 12_000) {
        return position;
      }
      const states = await Promise.all(position.legs.map(async leg => adapters[leg.venue]
        .accountState(await store.getConnection(owner, leg.venue), { symbol: leg.symbol, marketId: leg.marketId })));
      const sizes = states.map(sizeOf);
      const matched = sizes[0].gt(0) && sizes[0].eq(sizes[1].negated()) &&
        sizes[0].lte(position.legs[0].quantity);
      const flat = sizes.every(size => size.isZero());
      const currentAttempt = position.attempt;
      const confirmed = currentAttempt?.orders.every(order => order.status === 'confirmed');
      position.sizes = sizes.map(size => size.toFixed());
      const managedClosed = currentAttempt?.action === 'close' && position.closeCaps?.every(size => dec(size).isZero());
      if (confirmed && managedClosed) position.status = 'closed';
      else if (states.some(state => state.openOrders)) position.status = 'needs_attention';
      else if (flat && confirmed && (currentAttempt.action === 'close' || position.everOpen)) position.status = 'closed';
      else if (flat && confirmed && !position.everOpen) position.status = 'no_fill';
      else if (flat) position.status = 'needs_attention';
      else if (matched && confirmed && currentAttempt.action === 'open') position.status = 'open';
      else position.status = 'needs_attention';
      if (position.status !== 'needs_attention') position.everOpen ||= !flat;
    } catch {
      position.status = 'needs_attention';
    }
    await store.putPosition(owner, position);
    return position;
  }

  function checkExecutionBook(leg, market, maxAge, opening = false) {
    const qty = dec(leg.quantity);
    const limit = dec(leg.limit);
    if (market.symbol !== leg.symbol || market.marketId !== leg.marketId ||
        !qty.div(market.step).isInteger() || !market.priceLimit(limit, leg.side).eq(limit) ||
        (market.maximum != null && qty.gt(market.maximum)) ||
        (opening && (market.reduceOnly || qty.lt(market.minimum) ||
          (market.minimumNotional != null && qty.mul(limit).lt(market.minimumNotional))))) throw new Error('A venue market changed. Request a new quote.');
    const latest = orderBooks?.latest?.(leg.venue, leg);
    const book = latest && latest.time > market.time ? latest : market;
    validateBook(book, Date.now(), maxAge);
    walk(leg.side === 'buy' ? book.asks : book.bids, leg.quantity, leg.side, dec(leg.limit));
  }

  async function submitLeg(current, leg, reduceOnly, submission) {
    try {
      const result = await current.adapter.submit(current.connection, leg, reduceOnly, submission.id, current.market);
      const size = dec(result.size);
      if (size.isFinite() && size.gte(0) && size.lte(leg.quantity) && (!result.rejected || size.isZero())) {
        return { ...submission, ...result, clientId: submission.id, size: size.toFixed(), status: 'confirmed' };
      }
    } catch {}
    return submission;
  }

  async function finishRemainingClose(owner, position, context, originalLeg, size, index) {
    const deadline = position.attempt.time + closeFollowUpWindow;
    const leg = { ...originalLeg, quantity: position.closeCaps[index] };
    const { adapter, connection, venue } = context;
    let market;
    try {
      if (Date.now() >= deadline) throw new Error('Close follow-up window expired.');
      const [book, state] = await Promise.all([
        adapter.market(position.asset, () => orderBooks?.read(venue, leg)),
        adapter.accountState(connection, leg),
      ]);
      market = book;
      if (state.openOrders || !sizeOf(state).eq(size) ||
          !dec(leg.quantity).div(market.step).isInteger() ||
          !market.priceLimit(dec(leg.limit), leg.side).eq(leg.limit)) {
        throw new Error('Venue position or market constraints changed.');
      }
      checkExecutionBook(leg, market, 5_000);
    } catch {
      position.attempt.autoClose = 'skipped';
      return size;
    }
    if (Date.now() >= deadline) {
      position.attempt.autoClose = 'skipped';
      return size;
    }

    const submission = { id: orderId(), venue, status: 'unknown', followUp: true };
    position.attempt.time = Date.now();
    position.attempt.orders.push(submission);
    await store.putPosition(owner, position);

    try {
      if (Date.now() >= deadline) throw new Error('Close follow-up window expired.');
      checkExecutionBook(leg, market, 5_000);
    } catch {
      position.attempt.orders.pop();
      position.attempt.autoClose = 'skipped';
      return size;
    }
    const result = await submitLeg({ adapter, connection, market }, leg, true, submission);
    position.attempt.orders[position.attempt.orders.length - 1] = result;
    if (result.status !== 'confirmed') return size;
    position.closeCaps[index] = dec(position.closeCaps[index]).minus(result.size).toFixed();
    return size.plus(dec(result.size).mul(leg.side === 'buy' ? 1 : -1));
  }

  async function execute(owner, id, { startAutomatic = false, background = false } = {}) {
    if (!ordersEnabled) throw new Error('Order submission is disabled on this server.');
    const pending = typeof id === 'string' && await store.consumeQuote(background ? 'automation:' + owner : owner, id);
    if (!pending) throw new Error('Quote expired. Request a new quote.');
    if (Boolean(pending.value.automation) !== startAutomatic) throw new Error('Confirm this quote in the selected trading mode.');
    const { asset, action, legs, positionId, expires } = pending.value;
    const position = positionId ? await getPosition(owner, positionId) : { id, asset, legs, everOpen: false };
    const contextLegs = action === 'open' ? legs : position.legs;
    const contexts = await Promise.all(contextLegs.map(async leg => {
      const { venue } = leg;
      const adapter = adapters[venue];
      const connection = await store.getConnection(owner, venue);
      if (!connection || pending.accounts[venue] !== connection.account) {
        throw new Error('A venue account changed. Request a new quote.');
      }
      const contract = legs.find(candidate => candidate.venue === venue);
      const [state, account, market] = await Promise.all([
        adapter.accountState(connection, leg),
        adapter.validate ? adapter.validate(connection) : connection.account,
        contract && adapter.market(asset, () => orderBooks?.read(venue, contract)),
      ]);
      if (account !== connection.account) throw new Error('An order credential no longer belongs to the connected account.');
      return { venue, adapter, connection, state, market };
    }));
    if (expires <= Date.now()) throw new Error('Quote expired before the venue checks finished.');
    const connected = await Promise.all(contexts.map(({ venue }) => store.getConnection(owner, venue)));
    if (contexts.some(({ connection }, index) => connected[index]?.account !== connection.account)) {
      throw new Error('A venue account changed. Request a new quote.');
    }
    if (action === 'open') {
      await checkOpen(contexts, asset, owner);
      checkBuyingPower(contexts, legs);
    } else {
      const amounts = closeSizes(position, contexts);
      if (contexts.some(({ venue, state }, index) =>
        !amounts[index].eq(legs.find(leg => leg.venue === venue)?.quantity ?? '0') ||
        (pending.venueSizes && !sizeOf(state).eq(pending.venueSizes[venue])))) {
        throw new Error('Position size changed. Request a new close quote.');
      }
    }
    const checkBoth = () => {
      for (const leg of legs) {
        const { market } = contexts.find(candidate => candidate.venue === leg.venue);
        checkExecutionBook(leg, market, action === 'open' ? 5_000 : undefined, action === 'open');
      }
      if (expires <= Date.now()) throw new Error('Quote expired before order submission.');
    };
    checkBoth();
    const previous = action === 'close' ? structuredClone(position) : null;
    const submissions = legs.map(leg => ({ venue: leg.venue, id: orderId(), status: 'unknown' }));
    position.closeCaps = contexts.map(({ venue }) => legs.find(leg => leg.venue === venue)?.quantity ?? '0');
    position.status = action === 'open' ? 'opening' : 'closing';
    position.attempt = { time: Date.now(), action, quoteId: id, orders: submissions };
    await store.putPosition(owner, position);
    // The durable intent can take longer than the remaining quote lifetime.
    try {
      checkBoth();
    } catch (error) {
      await store.putPosition(owner, previous ?? { ...position, status: 'no_fill', closeCaps: ['0', '0'],
        sizes: ['0', '0'], attempt: { ...position.attempt, orders: [], skipped: true } });
      throw error;
    }
    // Submit in parallel, but never let a delayed write overwrite a newer fill.
    let writes = Promise.resolve();
    const results = await Promise.allSettled(legs.map(async (leg, index) => {
      const current = contexts.find(candidate => candidate.venue === leg.venue);
      const result = await submitLeg(current, leg, action === 'close', submissions[index]);
      if (result.status !== 'confirmed') return;
      position.attempt.orders[index] = result;
      if (action === 'open' && dec(result.size).gt(0)) position.everOpen = true;
      const slot = contexts.indexOf(current);
      position.closeCaps[slot] = action === 'open' ? result.size : dec(position.closeCaps[slot]).minus(result.size).toFixed();
      const snapshot = structuredClone(position);
      writes = writes.catch(() => {}).then(() => store.putPosition(owner, snapshot));
      await writes;
    }));
    const writeFailure = results.find(result => result.status === 'rejected');
    if (writeFailure) throw writeFailure.reason;

    if (position.attempt.orders.some(order => order.status !== 'confirmed')) return reconcile(owner, position);
    // Terminal IOC fills are authoritative for these orders, even while position feeds catch up.
    const sizes = contexts.map(({ venue, state }) => {
      const order = position.attempt.orders.find(candidate => candidate.venue === venue);
      const leg = legs.find(candidate => candidate.venue === venue);
      const before = sizeOf(state);
      return order ? before.plus(dec(order.size).mul(leg.side === 'buy' ? 1 : -1)) : before;
    });
    position.sizes = sizes.map(size => size.toFixed());
    if (action === 'close' && legs.length === 2 && position.closeCaps.filter(size => dec(size).isZero()).length === 1) {
      const index = position.closeCaps.findIndex(size => !dec(size).isZero());
      const context = contexts[index];
      const leg = legs.find(candidate => candidate.venue === context.venue);
      sizes[index] = await finishRemainingClose(owner, position, context, leg, sizes[index], index);
      position.sizes[index] = sizes[index].toFixed();
    }
    const flat = sizes.every(size => size.isZero());
    if (action === 'close') {
      const complete = position.closeCaps.every(size => dec(size).isZero());
      const pending = position.attempt.orders.some(order => order.status === 'unknown');
      position.status = pending ? 'closing' : complete ? 'closed' : 'needs_attention';
    } else if (flat) position.status = 'no_fill';
    else position.status = sizes[0].eq(sizes[1].negated()) ? 'open' : 'needs_attention';
    await store.putPosition(owner, position);
    return position;
  }

  return { quote, execute, refresh: async (owner, id) => reconcile(owner, await getPosition(owner, id)) };
}
