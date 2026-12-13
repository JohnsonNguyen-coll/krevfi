import { randomBytes, randomUUID } from 'node:crypto';
import { sameRestingOrders } from './restingOrders.js';
import Decimal from 'decimal.js';
import { dec, onStep, prepareLeg, validateBook } from './book.js';
import { tradeAssets } from './pairs.js';

export const makerVenue = 'tradexyz';
const uid = () => randomBytes(16).toString('hex');
const field = (value, min, max, integer = false) => {
  const n = Number(value);
  if (!['number', 'string'].includes(typeof value) || !String(value).trim() ||
    !Number.isFinite(n) || n < min || n > max || (integer && !Number.isInteger(n))) {
    throw new Error('Check quote size, fees, timing and risk limits.');
  }
  return n;
};

function settings(input) {
  const venue = input.venue ?? makerVenue;
  if (typeof venue !== 'string' || !Object.hasOwn(tradeAssets, venue) || !tradeAssets[venue].includes(input.asset)) {
    throw new Error('Choose a supported market.');
  }
  const orderUsd = field(input.orderUsd, 12, 10000);
  const levels = field(input.levels ?? 1, 1, 3, true);
  if (orderUsd < levels * 12) throw new Error('Allow at least $12 per level.');
  return {
    venue, asset: input.asset, orderUsd, levels, inventoryUsd: field(input.inventoryUsd, orderUsd, 50000),
    distanceBps: field(input.distanceBps, 1, 200), refreshSeconds: field(input.refreshSeconds, 5, 60, true),
    durationMinutes: field(input.durationMinutes, 1, 60, true), smart: input.smart === true,
    balance: input.balance === true, windDown: input.windDown === true,
    stopUsd: field(input.stopUsd ?? 5, 0.01, 50000), slippage: field(input.slippage ?? 20, 1, 100),
    makerBps: field(input.makerBps ?? 2, -10, 100), takerBps: field(input.takerBps ?? 5, 0, 100),
  };
}

export function makerQuotes(market, config, inventory, maxQuantity, now = Date.now()) {
  validateBook(market, now, 5000);
  if (market.reduceOnly || market.makerAllowed === false) throw new Error('Post-only quotes unavailable on this market.');
  const [bid, ask] = [market.bids[0][0], market.asks[0][0]];
  const mid = bid.plus(ask).div(2);
  const cap = Decimal.min(maxQuantity, dec(config.inventoryUsd).div(mid));
  const move = config.mid ? mid.div(config.mid).minus(1).abs().times(10000) : dec(0);
  const volatility = dec(config.volatility ?? 0).mul(0.7).plus(move.mul(0.3));
  const distance = dec(config.distanceBps).plus(config.smart ? Decimal.min(volatility, config.distanceBps * 2) : 0);
  const skew = config.balance ? Decimal.clamp(inventory.div(cap), -1, 1).mul(0.65) : dec(0);
  const levels = config.levels ?? 1;
  const legs = [];
  for (let i = 0; i < levels; i++) {
    for (const side of ['buy', 'sell']) {
      const buy = side === 'buy';
      const offset = mid.mul(distance).mul(dec(i + 1).plus(buy ? skew : skew.neg())).div(10000);
      const target = buy ? Decimal.min(bid, mid.minus(offset)) : Decimal.max(ask, mid.plus(offset));
      const price = market.priceLimit(target, side);
      if (!price.isFinite() || price.lte(0) || (buy ? price.gt(target) : price.lt(target))) throw new Error('Unsafe tick rounding.');
      const sameSide = legs.filter(leg => leg.side === side);
      if (sameSide.some(leg => price.eq(leg.price))) continue;
      const room = sameSide.reduce((left, leg) => left.minus(leg.quantity), buy ? cap.minus(inventory) : cap.plus(inventory));
      const size = onStep(Decimal.min(dec(config.orderUsd).div(levels).div(price), room), market.step);
      if (size.lte(0) || size.lt(market.minimum) || size.mul(price).lt(market.minimumNotional ?? 10)) continue;
      if (market.maximum && size.gt(market.maximum)) throw new Error('Quote exceeds the market maximum.');
      legs.push({ side, price: price.toFixed(), quantity: size.toFixed(), marketId: market.marketId });
    }
  }
  return { mid: mid.toFixed(), volatility: volatility.toFixed(), distance: distance.toFixed(2), legs };
}

// Book each terminal fill once, in the same persisted update that removes its quote.
function record(job, q, filled, taker = false) {
  const size = dec(filled);
  if (!size.isFinite() || size.lt(0) || size.gt(q.quantity)) throw new Error('Unverified fill quantity.');
  const sign = q.side === 'buy' ? 1 : -1;
  if (!size.isZero() && (!dec(q.price).isFinite() || dec(q.price).lte(0))) throw new Error('Unverified fill price.');
  const value = size.isZero() ? dec(0) : size.times(q.price);
  const fees = value.times((taker ? job.takerBps : job.makerBps) ?? 0).div(10000);
  job.inventory = dec(job.inventory).plus(size.times(sign)).toFixed();
  job.cash = dec(job.cash ?? 0).minus(value.times(sign)).minus(fees).toFixed();
  job.fees = dec(job.fees ?? 0).plus(fees).toFixed();
  job.volume = dec(job.volume ?? 0).plus(value).toFixed();
  if (!taker) job.makerVolume = dec(job.makerVolume ?? 0).plus(value).toFixed();
}
const mark = (job, mid) => dec(job.cash ?? 0).plus(dec(job.inventory).mul(mid)).toFixed();

export function marketMakingService(store, adapters, readMarket, enabled, now = Date.now) {
  const resolve = venue => adapters[venue];
  async function save(owner, job, changes) {
    Object.assign(job, changes);
    await store.putAutomation(owner, job);
    return job;
  }

  async function start(owner, input) {
    if (!enabled) throw new Error('Market making order submission is disabled.');
    const config = settings(input);
    const { venue, asset } = config;
    const adapter = resolve(venue);
    if (!adapter?.makerState) throw new Error('Market making unavailable on this venue.');
    const jobs = await store.listAutomation(owner);
    if (jobs.some(job => job.nextAt != null && (job.kind === 'market-making' ||
      (job.asset === asset && (job.long === venue || job.short === venue))))) {
      throw new Error('Stop the existing bot before starting market making on this account.');
    }
    const positions = await store.listActivePositions(owner);
    if (positions.some(row => row.asset === asset && row.legs.some(leg => leg.venue === venue))) {
      throw new Error('Close the existing pair before quoting this market.');
    }
    const connection = await store.getConnection(owner, venue);
    if (!connection) throw new Error('Connect this venue first.');
    const verified = await adapter.validate(connection);
    const market = await readMarket(asset, venue);
    const state = await adapter.makerState(connection, market);
    if (verified !== connection.account || state.openOrders || !dec(state.size).isZero()) {
      throw new Error('Start with a flat market and no open orders.');
    }
    const initial = makerQuotes(market, config, dec(0), Infinity, now());
    if (initial.legs.length !== 2 * config.levels) throw new Error('Increase order size or distance, or use fewer levels.');
    if (!dec(state.available).isFinite() || dec(state.available).lt(config.orderUsd * 2)) throw new Error('Available margin is below the total quote size.');
    return save(owner, {
      id: randomUUID(), kind: 'market-making', account: connection.account, symbol: market.symbol, marketId: market.marketId,
      ...config, createdAt: now(), endAt: now() + config.durationMinutes * 60000,
      maxQuantity: dec(config.inventoryUsd).div(initial.mid).toFixed(), inventory: '0', quotes: [],
      cash: '0', volume: '0', makerVolume: '0', fees: '0', pnl: '0', mid: initial.mid,
    }, { nextAt: now(), status: 'quoting' });
  }

  async function stop(owner, id) {
    const job = typeof id === 'string' && await store.getAutomation(owner, id);
    if (job?.kind !== 'market-making') throw new Error('Market Making session not found.');
    if (job.nextAt == null || job.status === 'closing') return job;
    return save(owner, job, { status: 'stopping', nextAt: now() });
  }

  async function clear(owner, job, adapter, c) {
    if (!job.quotes.length) return true;
    const pending = [];
    if (adapter.cancelMaker) await adapter.cancelMaker(c, job.quotes).catch(() => {});
    for (const q of job.quotes) {
      try {
        if (adapter.cancelQuote) {
          // Never cancel by account or symbol alone.
          // A confirmed Aptos transaction must not keep spending gas while the indexer catches up.
          if (!q.cancelConfirmed) {
            if (job.venue === 'decibel') {
              const settled = await adapter.settledQuote(c, q).catch(() => undefined);
              if (settled != null) { record(job, q, settled); continue; }
              if ((q.cancelAttempts ?? 0) >= 2) throw new Error();
              q.cancelAttempts = (q.cancelAttempts ?? 0) + 1;
            }
            try {
              await adapter.cancelQuote(c, q);
              if (job.venue === 'decibel') q.cancelConfirmed = true;
            } catch { /* Reconcile even when the cancel response was lost. */ }
          }
          const filled = await adapter.settledQuote(c, q);
          if (filled == null) throw new Error();
          record(job, q, filled);
        } else {
          const result = await adapter.makerStatus(c, q.id);
          const status = result.status ?? result;
          if (status === 'unknownOid' && now() >= q.sentAt + 20000) {
            const state = await adapter.makerState(c, job);
            if (state.openOrders) throw new Error();
            job.uncertain = true;
          } else if (/^(filled|canceled|rejected|.*Canceled|.*Rejected|scheduledCancel|internalCancel)$/.test(status)) {
            if (result.filled == null || (status === 'filled' && !dec(result.filled).eq(q.quantity))) throw new Error();
            record(job, q, result.filled);
          } else throw new Error();
        }
      } catch { pending.push(q); }
    }
    if (pending.length && pending.every(q => now() > q.sentAt + 120000)) {
      const state = await adapter.makerState(c, job).catch(() => null);
      if (state && state.openOrders === false) {
        job.uncertain = true;
        pending.length = 0;
      }
    }
    await save(owner, job, { quotes: pending, pnl: mark(job, job.mid) });
    return !pending.length;
  }

  async function advance(owner, job) {
    const adapter = resolve(job.venue);
    const connection = await store.getConnection(owner, job.venue);
    const update = changes => save(owner, job, changes);
    const pause = note => update({ status: 'paused', nextAt: null, note });
    if (!adapter || connection?.account !== job.account) {
      return update({ status: 'cleanup', nextAt: now() + 10000, note: 'Restore the original connection to confirm cancellation.' });
    }
    const marketNow = async () => {
      const m = await readMarket(job.asset, job.venue);
      if (m.symbol !== job.symbol || (job.marketId != null && m.marketId !== job.marketId)) throw new Error('Market changed.');
      validateBook(m, now(), 5000);
      return m;
    };
    let stopping = ['stopping', 'cleanup', 'closing', 'submitting'].includes(job.status) || !enabled ||
      now() >= job.endAt || now() - job.nextAt > 30000;
    if (!stopping && job.status === 'quoting' && job.quotes.length) {
      try {
        const market = await marketNow();
        const plan = makerQuotes(market, job, dec(job.inventory), job.maxQuantity, now());
        const pnl = mark(job, plan.mid);
        const unchanged = plan.legs.length === job.quotes.length && plan.legs.every(leg => job.quotes.some(q =>
          q.side === leg.side && q.price === leg.price && q.quantity === leg.quantity));
        // Skip the extra account read when a replacement is already necessary.
        if (dec(pnl).lte(-job.stopUsd)) {
          job.lossTriggered = true;
          stopping = true;
        } else if (unchanged) {
          const state = await adapter.makerState(connection, market, true);
          validateBook(market, now(), 5000);
          const available = dec(state.available);
          if (now() < job.endAt && dec(state.size).eq(job.inventory) && available.isFinite() &&
              available.gte(job.orderUsd * 2) && sameRestingOrders(job, market, state)) {
            return update({ mid: plan.mid, volatility: plan.volatility, distance: plan.distance, pnl,
              nextAt: Math.min(job.endAt, now() + job.refreshSeconds * 1000) });
          }
        }
      } catch { stopping = true; }
    }
    if (!await clear(owner, job, adapter, connection)) {
      return update({ status: stopping ? 'cleanup' : 'checking', nextAt: now() + 5000,
        note: 'Waiting for final order reports. Check open orders directly on the venue.' });
    }
    if (job.uncertain) return update({ status: 'stopped', nextAt: null, pnl: null, note: 'No resting orders found. Verify fills on the venue.' });
    let market, state, plan;
    try {
      market = await marketNow();
      state = await adapter.makerState(connection, market);
      validateBook(market, now(), 5000);
      if (state.openOrders || !dec(state.size).eq(job.inventory)) {
        return pause('Quotes cleared. Inventory or orders differ from session fills. Check the venue before trading.');
      }
      const mid = market.bids[0][0].plus(market.asks[0][0]).div(2);
      job.pnl = mark(job, mid);
      if (dec(job.pnl).lte(-job.stopUsd)) job.lossTriggered = true;
      if (stopping || job.lossTriggered || now() >= job.endAt) {
        if (!enabled || !job.windDown || dec(job.inventory).isZero()) {
          return update({ status: 'stopped', nextAt: null, note: 'Quotes cleared. Any remaining inventory stays on the venue.' });
        }
        if (job.status === 'closing' || now() > job.endAt + 60000 || now() - job.nextAt > 60000) return pause('Verify the previous close on the venue.');
        const quantity = dec(job.inventory).abs().toFixed();
        if (dec(quantity).gt(job.maxQuantity)) return pause('Inventory outside session limits. Check the venue.');
        const side = dec(job.inventory).gt(0) ? 'sell' : 'buy';
        const leg = { symbol: job.symbol, marketId: job.marketId, quantity, side, ...prepareLeg(market, side, quantity, job.slippage) };
        await update({ status: 'closing', nextAt: now() + 15000 });
        validateBook(market, now(), 5000);
        const result = await adapter.submit(connection, leg, true, uid(), market);
        if (result.rejected && !dec(result.size).isZero()) throw new Error('Contradictory fill.');
        record(job, { ...leg, price: result.price ?? leg.average }, result.size, true);
        job.pnl = mark(job, mid);
        const final = await adapter.makerState(connection, market);
        if (!dec(final.size).isZero() || !dec(job.inventory).isZero() || final.openOrders) return pause('Wind Down incomplete. Check remaining inventory.');
        return update({ status: 'stopped', nextAt: null, note: 'Wind Down confirmed. No inventory remains.' });
      }
      const inventory = dec(state.size);
      if (inventory.abs().gt(job.maxQuantity) || !dec(state.available).isFinite() || dec(state.available).lt(job.orderUsd * 2)) {
        return pause('Inventory or available margin reached the session limit.');
      }
      plan = makerQuotes(market, job, inventory, job.maxQuantity, now());
      if (!plan.legs.length) return pause('No quote fits the current inventory and order limits.');
    } catch {
      return pause('Quotes cleared. Could not verify the book, balance or close. Check the venue.');
    }
    const sentAt = now();
    const quotes = plan.legs.map(leg => ({ ...leg, symbol: market.symbol, ...(market.chainHash && { chainHash: market.chainHash }),
      sentAt, id: (job.venue === makerVenue ? '0x' : '') + uid() }));
    const changes = { status: 'submitting', mid: plan.mid, volatility: plan.volatility, distance: plan.distance,
      note: null, nextAt: Math.min(job.endAt, sentAt + job.refreshSeconds * 1000) };
    try {
      if (adapter.placeMaker) {
        await update({ ...changes, quotes });
        validateBook(market, now(), 5000);
        if (now() >= job.endAt) throw new Error();
        await adapter.placeMaker(connection, quotes, Math.min(job.endAt, sentAt + 8000));
      } else {
        for (const q of quotes) {
          if (now() - market.time > 3000) market = await marketNow();
          validateBook(market, now(), 5000);
          if (now() >= job.endAt || market.reduceOnly || market.makerAllowed === false ||
              !dec(q.quantity).div(market.step).isInteger() || dec(q.quantity).lt(market.minimum) ||
              (market.maximum != null && dec(q.quantity).gt(market.maximum)) ||
              dec(q.quantity).mul(q.price).lt(market.minimumNotional ?? 0) ||
              !market.priceLimit(dec(q.price), q.side).eq(q.price) || (q.side === 'buy'
            ? market.asks[0][0].lte(q.price) : market.bids[0][0].gte(q.price))) throw new Error();
          q.sentAt = now();
          await update({ ...changes, quotes: [...job.quotes, q] });
          if (now() >= job.endAt || now() - market.time > 5000) {
            job.quotes.pop();
            throw new Error();
          }
          q.receipt = await adapter.postQuote(connection, q, market);
        }
      }
      return update({ status: 'quoting' });
    } catch {
      return update({ status: 'cleanup', nextAt: now(), note: 'Placement unconfirmed. Clearing session quotes.' });
    }
  }
  return { start, stop, advance };
}
