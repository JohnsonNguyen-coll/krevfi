import { platformRate } from '../../frontend/src/markets.js';
import { dec, sameQuantity, validateBook, walk } from './book.js';
import { pairTradeAssetIds } from './pairs.js';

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

export function estimateRadarCosts(capital, long, short, markets) {
  markets.forEach(market => validateBook(market));
  if (markets.some(market => market.reduceOnly)) throw new Error('A market only accepts position reductions.');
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

  return async ({ asset, long, short, capital }) => {
    if (!pairTradeAssetIds.has(asset) || long === short || !Object.hasOwn(adapters, long) || !Object.hasOwn(adapters, short)) {
      return { error: 'Order-book data is unavailable for this pair.' };
    }
    if (!Number.isFinite(capital) || capital < 2 || capital > 200_000) return { error: 'Enter total capital from $2 to $200,000.' };
    let markets;
    try { markets = await Promise.all([readMarket(long, asset), readMarket(short, asset)]); }
    catch { return { error: 'Order-book data is unavailable for this pair.' }; }
    try { return estimateRadarCosts(capital, long, short, markets); }
    catch { return { error: 'Current depth or order limits cannot support this size.' }; }
  };
}
