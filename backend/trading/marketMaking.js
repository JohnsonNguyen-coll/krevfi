import { randomBytes, randomUUID } from 'node:crypto';
import Decimal from 'decimal.js';
import { dec, onStep, validateBook } from './book.js';
import { tradeAssets } from './pairs.js';

export const makerVenue = 'tradexyz';
const minQuote = 10;
const ambiguousWindow = 20_000;
const field = (value, min, max, integer = false) => {
  if (!['number', 'string'].includes(typeof value) || value === '') {
    throw new Error('Check the size, spread, inventory cap and timing limits.');
  }
  const amount = Number(value);
  if (!Number.isFinite(amount) || amount < min || amount > max || (integer && !Number.isInteger(amount))) {
    throw new Error('Check the size, spread, inventory cap and timing limits.');
  }
  return amount;
};

function settings(input) {
  if (!tradeAssets[makerVenue].includes(input.asset)) throw new Error('Choose a supported TradeXYZ market.');
  const orderUsd = field(input.orderUsd, 12, 10_000);
  const inventoryUsd = field(input.inventoryUsd, orderUsd, 50_000);
  return {
    asset: input.asset, orderUsd, inventoryUsd, distanceBps: field(input.distanceBps, 1, 200),
    refreshSeconds: field(input.refreshSeconds, 5, 60, true), durationMinutes: field(input.durationMinutes, 1, 60, true),
  };
}

export function makerQuotes(market, config, inventory, maxQuantity, now = Date.now()) {
  validateBook(market, now, 5_000);
  const [bid, ask] = [market.bids[0][0], market.asks[0][0]];
  const mid = bid.plus(ask).div(2);
  // The fixed base-unit cap from launch also bounds exposure if price falls.
  const cap = Decimal.min(maxQuantity, dec(config.inventoryUsd).div(mid));
  const offset = mid.mul(config.distanceBps).div(10_000);
  const legs = ['buy', 'sell'].flatMap(side => {
    const buy = side === 'buy';
    const target = buy ? Decimal.min(bid, mid.minus(offset)) : Decimal.max(ask, mid.plus(offset));
    const price = market.priceLimit(target, side);
    if (!price.isFinite() || price.lte(0) || (buy ? price.gt(target) : price.lt(target))) {
      throw new Error('Could not round a post-only price safely.');
    }
    const room = buy ? cap.minus(inventory) : cap.plus(inventory);
    const size = onStep(Decimal.min(dec(config.orderUsd).div(price), room), market.step);
    // Smaller reducing quotes can be useful near the cap. Suppress dust.
    if (size.lt(market.minimum) || size.mul(price).lt(minQuote)) return [];
    return [{ side, price: price.toFixed(), quantity: size.toFixed(), marketId: market.marketId }];
  });
  return { mid: mid.toFixed(), bookBid: bid.toFixed(), bookAsk: ask.toFixed(), asOf: market.time, legs };
}

export function marketMakingService(store, adapter, readMarket, enabled, now = Date.now) {
  async function save(owner, job, changes) {
    Object.assign(job, changes);
    await store.putAutomation(owner, job);
    return job;
  }

  async function cancel(owner, job, connection) {
    if (!job.quotes.length) return true;
    await adapter.cancelMaker(connection, job.quotes).catch(() => {});
    const statuses = await Promise.allSettled(job.quotes.map(quote => adapter.makerStatus(connection, quote.id)));
    const pending = job.quotes.filter((quote, index) => {
      const entry = statuses[index];
      if (entry.status === 'rejected') return true;
      if (entry.value === 'unknownOid') return now() < quote.sentAt + ambiguousWindow;
      return !/^(?:filled|canceled|rejected|.*Canceled|.*Rejected|scheduledCancel|internalCancel)$/.test(entry.value);
    });
    if (statuses.some(entry => entry.status === 'fulfilled' && entry.value === 'unknownOid')) {
      const open = await adapter.makerState(connection, { symbol: job.symbol }).then(state => state.openOrders, () => true);
      if (open) return false;
    }
    await save(owner, job, { quotes: pending });
    return !pending.length;
  }

  async function start(owner, input) {
    if (!enabled) throw new Error('Market making order submission is disabled.');
    const config = settings(input);
    const jobs = await store.listAutomation(owner);
    if (jobs.some(job => job.nextAt != null && (job.kind === 'market-making' ||
      (job.asset === config.asset && (job.long === makerVenue || job.short === makerVenue))))) {
      throw new Error('Stop the existing bot before starting market making on this account.');
    }
    const positions = await store.listActivePositions(owner);
    if (positions.some(row => row.asset === config.asset && row.legs.some(leg => leg.venue === makerVenue))) {
      throw new Error('Close the existing pair before quoting this market.');
    }
    const connection = await store.getConnection(owner, makerVenue);
    if (!connection) throw new Error('Connect your TradeXYZ account first.');
    const market = await readMarket(config.asset);
    const [state, verified] = await Promise.all([
      adapter.makerState(connection, market), adapter.validate(connection),
    ]);
    if (verified !== connection.account || state.openOrders || !dec(state.size).isZero()) {
      throw new Error('Start with a flat TradeXYZ market and no open orders.');
    }
    const initial = makerQuotes(market, config, dec(0), dec(config.inventoryUsd).div(market.bids[0]?.[0] ?? 1), now());
    if (initial.legs.length !== 2) throw new Error('The order size cannot meet the market minimum on both sides.');
    if (!dec(state.available).isFinite() || dec(state.available).lt(config.orderUsd * 2)) throw new Error('Available margin is below the total quote size.');
    return save(owner, {
      id: randomUUID(), kind: 'market-making', venue: makerVenue, account: connection.account, symbol: market.symbol,
      ...config, createdAt: now(), endAt: now() + config.durationMinutes * 60_000,
      maxQuantity: dec(config.inventoryUsd).div(initial.mid).toFixed(), inventory: '0', quotes: [],
    }, { nextAt: now(), status: 'quoting' });
  }

  async function stop(owner, id) {
    const job = typeof id === 'string' && await store.getAutomation(owner, id);
    if (job?.kind !== 'market-making') throw new Error('Market Making session not found.');
    if (job.nextAt == null && !job.quotes.length) return job;
    return save(owner, job, { status: 'stopping', nextAt: now() });
  }

  async function advance(owner, job) {
    const time = now();
    const stopping = job.status === 'stopping' || job.status === 'cleanup' || !enabled ||
      time >= job.endAt || time - job.nextAt > 30_000;
    const connection = await store.getConnection(owner, makerVenue);
    if (connection?.account !== job.account) {
      return save(owner, job, { status: 'cleanup', nextAt: now() + 10_000, note: 'Restore the original TradeXYZ connection to confirm cancellation.' });
    }

    if (!stopping && job.status === 'quoting' && job.quotes.length) {
      try {
        const market = await readMarket(job.asset);
        const state = await adapter.makerState(connection, market);
        const inventory = dec(state.size);
        const unchanged = inventory.eq(job.inventory) && state.working?.length === job.quotes.length
          && job.quotes.every(quote => state.working.some(order => order.cloid === quote.id && dec(order.sz).eq(quote.quantity)));
        if (unchanged && dec(state.available).isFinite() && dec(state.available).gte(job.orderUsd * 2)) {
          const plan = makerQuotes(market, job, inventory, job.maxQuantity, now());
          if (plan.legs.length === job.quotes.length && plan.legs.every(leg => job.quotes.some(quote =>
            quote.side === leg.side && quote.price === leg.price && quote.quantity === leg.quantity))) {
            return save(owner, job, { mid: plan.mid, nextAt: Math.min(job.endAt, now() + job.refreshSeconds * 1_000) });
          }
        }
      } catch {
        // Do not retain resting orders when the market or account cannot be verified.
      }
    }

    if (!await cancel(owner, job, connection)) {
      return save(owner, job, { status: stopping ? 'cleanup' : 'checking', nextAt: now() + 5_000,
        note: 'Waiting for TradeXYZ to confirm existing orders. No new orders will be sent until checked.' });
    }
    if (stopping) return save(owner, job, { status: 'stopped', nextAt: null, note: 'Quotes cleared. Any filled inventory remains in TradeXYZ.' });

    let plan, state;
    try {
      const market = await readMarket(job.asset);
      state = await adapter.makerState(connection, market);
      if (state.openOrders) throw new Error('An external order is open on this market.');
      const inventory = dec(state.size);
      if (!inventory.isFinite() || inventory.abs().gt(job.maxQuantity) ||
        !dec(state.available).isFinite() || dec(state.available).lt(job.orderUsd * 2)) {
        throw new Error('Inventory or available margin reached the session limit.');
      }
      plan = makerQuotes(market, job, inventory, job.maxQuantity, now());
      if (!plan.legs.length) throw new Error('No quote fits the current inventory and order limits.');
    } catch (error) {
      return save(owner, job, { status: 'paused', nextAt: null, note: error.message || 'Market data is unavailable.' });
    }
    if (now() >= job.endAt) return save(owner, job, { status: 'stopped', nextAt: null, note: 'Session ended.' });

    const sentAt = now();
    const quotes = plan.legs.map(leg => ({ ...leg, sentAt, id: '0x' + randomBytes(16).toString('hex') }));
    await save(owner, job, { status: 'checking', inventory: String(state.size), mid: plan.mid, quotes, note: null,
      nextAt: Math.min(job.endAt, sentAt + job.refreshSeconds * 1_000) });
    try {
      await adapter.placeMaker(connection, quotes, Math.min(job.endAt, sentAt + 8_000));
      return save(owner, job, { status: 'quoting' });
    } catch {
      return save(owner, job, { status: 'cleanup', nextAt: now(), note: 'Placement was not confirmed. Clearing this session’s quotes.' });
    }
  }

  return { start, stop, advance };
}
