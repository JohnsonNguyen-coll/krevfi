import { ConnectionError } from './connectionErrors.js';
import { referenceAssetTicker } from '../referenceMarkets.js';
import { createHmac } from 'node:crypto';
import { requestJson } from '../fundingSources.js';
import { dec, onStep, positiveLevels } from './book.js';

const host = 'https://api.ondoperps.xyz';

export function ondoHeaders(connection, method, pathWithQuery, body = '', time = Date.now()) {
  const signature = createHmac('sha256', connection.apiSecret)
    .update(String(time) + method + pathWithQuery + body)
    .digest('hex');
  return { 'ONDO-KEY-ID': connection.keyId, 'ONDO-TIMESTAMP': String(time), 'ONDO-SIGN': signature };
}

// Only expose fixed messages. The upstream body may contain private request details.
function ondoFailure(reply, status) {
  if (status && ![400, 401, 403].includes(status)) return;
  switch (reply?.error_code) {
    case 'api_key_not_found': return new ConnectionError('Check the Ondo key ID or replace a revoked key.', 'ondo_key');
    case 'signature_mismatch': return new ConnectionError('Use the complete secret from the same Ondo API key.', 'ondo_signature');
    case 'timestamp_too_far': return new ConnectionError('Ondo rejected the server timestamp. Retry shortly.', 'ondo_clock', 503);
    case 'key_doesnt_have_scope': return new ConnectionError('Check the Ondo API key permissions.', 'ondo_scope', 403);
    case 'ip_not_permitted': return new ConnectionError('Ondo does not allow this server IP for the key.', 'ondo_ip', 403);
  }
}

async function request(path, params = {}, connection, payload, method = payload ? 'POST' : 'GET') {
  const query = new URLSearchParams(params).toString();
  const body = payload ? JSON.stringify(payload) : undefined;
  const headers = connection ? ondoHeaders(connection, method, query ? path + '?' + query : path, body) : {};
  if (body) headers['Content-Type'] = 'application/json';
  const envelope = await requestJson(host, path, params, {
    method, headers, body, mapHttpError: connection ? ondoFailure : undefined,
  });
  if (envelope?.success !== true)
    throw ondoFailure(envelope) ?? new ConnectionError('Ondo did not accept the request.', 'ondo_request');
  return envelope.result;
}

export function ondoAdapter() {
  async function validate(connection) {
    if (!/^ondoKeyId_[A-Za-z0-9_-]{6,160}$/.test(connection.keyId)
        || !/^ondoApiSecret_[A-Za-z0-9_./+=-]{8,250}$/.test(connection.apiSecret)) {
      throw new ConnectionError('Enter the complete Ondo API Key ID and API Secret.');
    }
    const [account, keys] = await Promise.all([
      request('/v1/account', {}, connection), request('/v1/api_keys', {}, connection),
    ]);
    if (!Array.isArray(keys) || !account)
      throw new ConnectionError('Ondo returned incomplete account details.', 'ondo_response', 502);
    const entry = keys.find(key => key.keyId === connection.keyId);
    if (!entry) throw new ConnectionError('Ondo did not list this key for the account.', 'ondo_key');
    if (!Array.isArray(entry.scopes) || !entry.scopes.includes('trade') || entry.scopes.includes('transfer')) {
      throw new ConnectionError('Create an Ondo API key with Trade permission and leave Transfer disabled.');
    }
    if (account.accountState !== 'open' || account.disabledFunctionality?.disablePerps || !account.accountID) {
      throw new ConnectionError('Ondo perps trading is unavailable for this account.');
    }
    return account.accountID;
  }

  async function market(id, liveBook) {
    const asset = referenceAssetTicker('ondo', id);
    if (!asset) throw new Error('Market is unavailable for pairing.');
    const symbol = asset + '-USD.P';
    const [listing, book] = await Promise.all([
      request('/v1/markets'),
      (async () => {
        const live = await liveBook?.();
        if (live) return live;
        const snapshot = await request('/v1/perps/depth', { market: symbol, depth: 50 });
        if (snapshot.market !== symbol) throw new Error('Ondo order book did not match the market.');
        return { time: Date.parse(snapshot.time), bids: positiveLevels(snapshot.bids), asks: positiveLevels(snapshot.asks) };
      })(),
    ]);
    const row = listing.perps?.tradingPairs?.find(item => item.market === symbol && item.pair?.base === asset
      && item.pair?.quote === 'USD' && !item.disabled && item.tradingState === 'TRADING');
    if (!row) throw new Error('Ondo market is unavailable.');
    const step = dec(row.baseIncrement);
    const tick = dec(row.quoteIncrement);
    return {
      symbol, marketId: symbol, ...book, step, minimum: step, maximum: row.maxPositionBaseSize,
      takerFee: row.takerFee,
      priceLimit: (cap, side) => side === 'buy' ? onStep(cap, tick) : cap.div(tick).ceil().mul(tick),
    };
  }

  async function accountState(connection, market, inspect = false) {
    const [balance, positions, open] = await Promise.all([
      request('/v1/perps/balance', {}, connection),
      request('/v1/perps/positions', {}, connection),
      request('/v1/perps/orders', { market: market.symbol, status: 'open', limit: inspect ? 10 : 1 }, connection),
    ]);
    if (balance.availableMargin == null || balance.underLiquidation || !Array.isArray(positions) || !Array.isArray(open)) {
      throw new Error('Ondo account state is unavailable.');
    }
    const rows = positions.filter(row => row.market === market.symbol);
    if (rows.length > 1 || rows.some(row => !['long', 'short', 'neutral'].includes(row.direction))) {
      throw new Error('Ondo returned an invalid position.');
    }
    const position = rows[0];
    const size = position && position.direction !== 'neutral'
      ? dec(position.netQuantity).abs().mul(position.direction === 'long' ? 1 : -1).toFixed() : '0';
    return { size, openOrders: open.length > 0, available: balance.availableMargin, takerFee: null,
      ...(inspect && { working: open }) };
  }

  async function submit(connection, leg, reduceOnly, id) {
    const receipt = await request('/v1/perps/orders', {}, connection, {
      side: leg.side, price: leg.limit, size: leg.quantity, market: leg.symbol,
      clientOrderId: id, type: 'limit', timeInForce: 'IOC', reduceOnly,
    });
    const confirmed = order => {
      if (order?.clientOrderId !== id || order.market !== leg.symbol ||
          (order.side && order.side !== leg.side) || (receipt?.orderId != null && order.orderId !== receipt.orderId) ||
          !['canceled', 'fullyfilled'].includes(order.status) || order.filledSize == null) return;
      const filled = dec(order.filledSize);
      if (filled.isFinite() && filled.gte(0) && filled.lte(leg.quantity) &&
          (order.status !== 'fullyfilled' || filled.eq(leg.quantity))) return { size: filled.toFixed(), id: order.orderId };
    };
    const immediate = confirmed(receipt);
    if (immediate) return immediate;
    for (let attempt = 0; attempt < 4; attempt++) {
      if (attempt) await new Promise(resolveDelay => setTimeout(resolveDelay, 350));
      const order = await request('/v1/perps/orders/client:' + id, {}, connection).catch(() => undefined);
      const result = confirmed(order);
      if (result) return result;
    }
    throw new Error('Ondo IOC fill needs reconciliation.');
  }

  const path = q => '/v1/perps/orders/client:' + q.id;
  async function postQuote(c, q) {
    const row = await request('/v1/perps/orders', {}, c, {
      market: q.symbol, side: q.side, size: q.quantity, price: q.price, clientOrderId: q.id,
      type: 'limit', timeInForce: 'GTC', postOnly: true, reduceOnly: false,
    });
    if (row?.clientOrderId !== q.id) throw new Error('Unconfirmed Ondo order.');
  }
  const cancelQuote = (c, q) => request(path(q), {}, c, undefined, 'DELETE');
  async function settledQuote(c, q) {
    const row = await request(path(q), {}, c);
    if (row?.clientOrderId === q.id && row.market === q.symbol && ['canceled', 'fullyfilled'].includes(row.status)) return row.filledSize;
  }

  return { validate, market, accountState, submit, makerState: accountState, postQuote, cancelQuote, settledQuote };
}
