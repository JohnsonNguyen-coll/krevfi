import { platformRate } from '../../frontend/src/markets.js';
import { dec, onStep, sameQuantity, validateBook, walk } from './book.js';
import { pairTradeAssetIds, tradeAssets } from './pairs.js';

// Entry-tier public schedules. A market-specific API rate takes precedence.
const defaultTakerRates = { lighter: 0, reya: 0.0003, risex: 0.0003, decibel: 0.00045, txflow: 0.00045, qfex: 0.001 };

function rateFor(venue, market) {
  const raw = market.radarTakerRate ?? market.takerFee ?? defaultTakerRates[venue];
  const rate = Number(raw);
  return raw != null && raw !== '' && Number.isFinite(rate) && rate >= 0 && rate <= 1 ? rate : null;
}

function roundTrip(market, size, venue) {
  const ask = market.asks[0][0];
  const bid = market.bids[0][0];
  const buy = walk(market.asks, size, 'buy').value;
  const sell = walk(market.bids, size, 'sell').value;
  if ((market.maximum != null && dec(size).gt(market.maximum))
      || (market.minimumNotional != null && (buy.lt(market.minimumNotional) || sell.lt(market.minimumNotional)))) {
    throw new Error('The size is outside the market limits.');
  }
  const spread = ask.minus(bid).mul(size);
  return {
    venue,
    buyNotional: buy.toNumber(),
    sellNotional: sell.toNumber(),
    fundingNotional: ask.plus(bid).mul(size).div(2).toNumber(),
    spread: spread.toNumber(),
    slippage: buy.minus(sell).minus(spread).toNumber(),
    takerRate: rateFor(venue, market),
  };
}

function commonStep(first, second) {
  const places = Math.max(first.decimalPlaces(), second.decimalPlaces());
  const scale = dec(10).pow(places);
  const a = BigInt(first.mul(scale).toFixed(0));
  const b = BigInt(second.mul(scale).toFixed(0));
  let x = a;
  let y = b;
  while (y !== 0n) [x, y] = [y, x % y];
  return dec((a / x * b).toString()).div(scale);
}

function roundTripCapacity(markets, slippageBps) {
  const quantities = [];
  const fraction = dec(slippageBps).div(10_000);
  for (const market of markets) {
    for (const [side, levels] of [['buy', market.asks], ['sell', market.bids]]) {
      const cap = levels[0][0].mul(side === 'buy' ? fraction.plus(1) : dec(1).minus(fraction));
      const priceLimit = market.priceLimit?.(cap, side) ?? cap;
      let quantity = dec(0);
      for (const [price, size] of levels) {
        if (side === 'buy' ? price.gt(priceLimit) : price.lt(priceLimit)) break;
        quantity = quantity.plus(size);
      }
      quantities.push(quantity);
    }
    if (market.maximum != null) quantities.push(dec(market.maximum));
  }
  const cap = quantities.reduce((a, b) => a.lt(b) ? a : b);
  const quantity = onStep(cap, commonStep(markets[0].step, markets[1].step));
  if (quantity.lte(0) || markets.some(market => quantity.lt(market.minimum))) return null;
  return quantity;
}

export function estimateRadarCosts(capital, long, short, markets, slippageBps) {
  markets.forEach(market => validateBook(market));
  if (markets.some(market => market.reduceOnly)) throw new Error('A market only accepts position reductions.');
  const capacity = slippageBps == null ? null : roundTripCapacity(markets, slippageBps);
  let maxSize;
  if (slippageBps != null) {
    maxSize = { quantity: '0', usdPerLeg: 0 };
    if (capacity) {
      try {
        const legs = [roundTrip(markets[0], capacity, long), roundTrip(markets[1], capacity, short)];
        maxSize = { quantity: capacity.toFixed(), usdPerLeg: Math.max(...legs.map(leg => leg.buyNotional)) };
      } catch {
        return { maxSize, code: 'size_unavailable', error: 'Order limits cannot support this pair at the selected slippage.' };
      }
    }
  }
  try {
    return { ...estimateAtCapital(capital, long, short, markets, capacity, slippageBps), maxSize };
  } catch (error) {
    if (slippageBps == null) throw error;
    return { maxSize, code: 'size_unavailable', error: 'Current depth or order limits cannot support this size.' };
  }
}

function estimateAtCapital(capital, long, short, markets, capacity, slippageBps) {
  const budget = dec(capital).div(2);
  const caps = markets.map(market => {
    let remaining = budget;
    let quantity = dec(0);
    for (const [price, size] of market.asks) {
      const fill = remaining.div(price).lt(size) ? remaining.div(price) : size;
      quantity = quantity.plus(fill);
      remaining = remaining.minus(fill.mul(price));
      if (fill.lt(size) || remaining.lte(0)) break;
    }
    if (!remaining.lte(0) && remaining.gt('0.00000001')) {
      throw new Error('Visible asks do not cover the target capital.');
    }
    return budget.div(quantity);
  });
  // Use the depth-adjusted prices for a matched, roundable quantity within
  // each leg's capital allocation. The final four fills are priced separately.
  const size = sameQuantity(budget, { ...markets[0], asks: [[caps[0]]] }, { ...markets[1], bids: [[caps[1]]] });
  if (slippageBps != null && (!capacity || dec(size).gt(capacity))) {
    throw new Error('Requested size exceeds the slippage limit.');
  }
  const legs = [roundTrip(markets[0], size, long), roundTrip(markets[1], size, short)];
  const platformFee = legs.reduce((fee, leg) => fee + (leg.buyNotional + leg.sellNotional) * platformRate, 0);
  return { quantity: size, legs, platformFee, asOf: Math.min(...markets.map(market => market.time)) };
}

export function createRadarCostReader(adapters) {
  const books = new Map();
  function readMarket(venue, asset) {
    const key = venue + ':' + asset;
    const now = Date.now();
    const existing = books.get(key);
    if (existing?.expires > now) return existing.promise;
    if (books.size >= 128) books.delete(books.keys().next().value);
    const entry = { expires: now + 10_000 };
    entry.promise = adapters[venue].market(asset).then(market => {
      entry.expires = Math.min(Date.now() + 5_000, market.time + 14_000);
      return market;
    }).catch(error => {
      if (books.get(key) === entry) books.delete(key);
      throw error;
    });
    books.set(key, entry);
    return entry.promise;
  }

  return async ({ asset, long, short, capital, slippageBps = 25 }) => {
    if (!pairTradeAssetIds.has(asset) || long === short || !Object.hasOwn(adapters, long) || !Object.hasOwn(adapters, short)
        || ![long, short].every(venue => tradeAssets[venue]?.includes(asset))) {
      return { code: 'unsupported_market', error: 'Trading is unavailable for this asset on one or both venues.' };
    }
    if (!Number.isFinite(capital) || capital < 2 || capital > 200_000) return { error: 'Enter total capital from $2 to $200,000.' };
    if (!Number.isInteger(slippageBps) || slippageBps < 1 || slippageBps > 200) {
      return { error: 'Enter a slippage limit from 1 to 200 bps.' };
    }
    let markets;
    try { markets = await Promise.all([readMarket(long, asset), readMarket(short, asset)]); }
    catch { return { code: 'order_book_unavailable', error: 'Could not load a live order book for both venues.' }; }
    try { return estimateRadarCosts(capital, long, short, markets, slippageBps); }
    catch { return { code: 'order_book_unavailable', error: 'One of the live order books could not be used.' }; }
  };
}
