import { dec } from './book.js';

// Normalize venue order identifiers and remaining base quantity, never original size alone.
const bookSide = value => value === 'B' ? 'buy' : value === 'A' ? 'sell' : null;
const bitSide = value => value === true ? 'buy' : value === false ? 'sell' : null;
const tag = (q, digits = 16) => BigInt('0x' + q.id.slice(0, digits)).toString();

function restingOrder(venue, r, m) {
  if (r.reduceOnly || r.reduce_only || r.is_reduce_only || r.isTrigger || r.is_tpsl) return null;
  switch (venue) {
    case 'tradexyz':
    case 'txflow':
      if (r.filledAmount != null && !dec(r.filledAmount).isZero()) return null;
      return { id: r.cloid, side: bookSide(r.side), price: r.limitPx, size: r.sz };
    case 'ondo':
      if (r.market !== m.symbol) return null;
      return { id: r.clientOrderId, side: r.side, price: r.price, size: dec(r.size).minus(r.filledSize) };
    case 'arcus':
      if (String(r.marketId) !== String(m.marketId)) return null;
      return { id: r.clientId, oid: r.orderId, side: r.side.toLowerCase(), price: r.price, size: r.remainingSize };
    case 'qfex':
      if (r.symbol !== m.symbol) return null;
      return { id: r.client_order_id, oid: r.order_id, side: r.side.toLowerCase(), price: r.price, size: r.quantity_remaining };
    case 'bullet':
      if (r.symbol !== m.symbol) return null;
      return { id: r.clientOrderId, side: r.side.toLowerCase(), price: r.price, size: dec(r.origQty).minus(r.executedQty) };
    case 'decibel':
      if (r.market !== m.marketId) return null;
      return { id: r.client_order_id, side: bitSide(r.is_buy), price: r.price, size: r.remaining_size };
    case 'reya':
      if (r.symbol !== m.symbol || r.postOnly === false) return null;
      return { id: r.clientOrderId, oid: r.orderId, side: bookSide(r.side), price: r.limitPx, size: dec(r.qty).minus(r.cumQty ?? (r.fillCount === 0 ? 0 : undefined)) };
    case 'risex':
      if (Number(r.market_id) !== m.marketId || !r.post_only || ![0, 1].includes(r.side)) return null;
      return { id: r.client_order_id, oid: r.order_id, side: bitSide(r.side === 0),
        price: m.tick.mul(r.price_ticks), size: m.step.mul(r.size_steps) };
    case 'lighter':
      if (r.market_index !== m.marketId) return null;
      return { id: r.client_order_index, side: typeof r.is_ask === 'boolean' ? bitSide(!r.is_ask) : null,
        price: r.price, size: r.remaining_base_amount };
    default:
      return null;
  }
}

function clientId(venue, q) {
  if (venue === 'lighter' || venue === 'bullet') return tag(q, 12);
  if (venue === 'risex') return String(BigInt('0x' + q.id.slice(0, 16)) || 1n);
  return venue === 'reya' ? tag(q) : q.id;
}

export function sameRestingOrders(job, market, state) {
  const rows = state.working;
  if (!state.openOrders || !Array.isArray(rows) || rows.length !== job.quotes.length) return false;
  try {
    const remaining = new Map(job.quotes.map(q => [clientId(job.venue, q), q]));
    return rows.every(row => {
      const order = restingOrder(job.venue, row, market);
      if (order?.id == null) return false;
      const id = String(order.id);
      const q = remaining.get(id);
      if (!q || q.marketId !== market.marketId || q.side !== order.side ||
          !dec(order.price).eq(q.price) || !dec(order.size).eq(q.quantity)) return false;
      if (q.receipt && 'oid' in order && order.oid !== q.receipt) return false;
      return remaining.delete(id);
    });
  } catch {
    // Incomplete or malformed orders must go through cancellation and reconciliation.
    return false;
  }
}
