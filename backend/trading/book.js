import Decimal from 'decimal.js';

export const dec = value => new Decimal(value);
export const onStep = (value, step) => dec(value).div(step).floor().times(step);
export const positiveLevels = levels => levels
  .map(([price, size]) => [dec(price), dec(size)])
  .filter(([price, size]) => price.isFinite() && size.isFinite() && price.gt(0) && size.gt(0));

export function validateBook({ bids, asks, time }, now = Date.now(), maxAge = 15_000) {
  const valid = (levels, bids) => levels.every(([price, size], i) =>
    price.isFinite() && price.gt(0) && size.isFinite() && size.gt(0) &&
    (!i || (bids ? price.lte(levels[i - 1][0]) : price.gte(levels[i - 1][0]))));
  if (!Number.isFinite(time) || time < now - maxAge || time > now + 3000 || !bids.length || !asks.length ||
    !valid(bids, true) || !valid(asks, false) || bids[0][0].gte(asks[0][0])) throw new Error('The venue order book is stale or unavailable.');
}

export function walk(levels, quantity, side, limit) {
  let remaining = dec(quantity);
  let value = dec(0);
  for (const [price, size] of levels) {
    if (limit && (side === 'buy' ? price.gt(limit) : price.lt(limit))) break;
    const filled = Decimal.min(remaining, size);
    value = value.plus(filled.mul(price));
    remaining = remaining.minus(filled);
    if (remaining.isZero()) return { average: value.div(quantity), worst: price, value };
  }
  throw new Error('The order book cannot fill the requested size within the price limit.');
}

export function sameQuantity(target, long, short) {
  // Keep stepping down until both venues accept the same underlying amount.
  let size = Decimal.min(dec(target).div(long.asks[0][0]), dec(target).div(short.bids[0][0]));
  for (let attempt = 0; attempt < 100; attempt++) {
    const buy = onStep(size, long.step);
    const sell = onStep(size, short.step);
    if (buy.eq(sell)) {
      if (buy.lte(0) || buy.lt(long.minimum) || buy.lt(short.minimum)) break;
      return buy.toFixed();
    }
    size = Decimal.min(buy, sell);
  }
  throw new Error('The entered notional cannot meet both venues’ size requirements.');
}

export function prepareLeg(market, side, quantity, capBps) {
  validateBook(market);
  const amount = dec(quantity);
  if (!amount.isFinite() || amount.lte(0) || !amount.div(market.step).isInteger()) throw new Error('The quantity does not match the venue’s lot size.');
  const levels = side === 'buy' ? market.asks : market.bids;
  const cap = levels[0][0].mul(dec(1).plus(dec(capBps).div(10_000).times(side === 'buy' ? 1 : -1)));
  const limit = market.priceLimit(cap, side);
  if (!limit.isFinite() || limit.lte(0) || (side === 'buy' ? limit.gt(cap) : limit.lt(cap))) throw new Error('Cannot round the slippage limit safely.');
  const depth = walk(levels, quantity, side, limit);
  const mid = market.asks[0][0].plus(market.bids[0][0]).div(2);
  return {
    limit: limit.toFixed(), average: depth.average.toFixed(), value: depth.value.toFixed(),
    slippage: depth.average.minus(mid).mul(quantity).mul(side === 'buy' ? 1 : -1).toFixed(),
  };
}
