import { ConnectionError } from './connectionErrors.js';
import { qfexProductCategory, referenceAssetTicker } from '../referenceMarkets.js';
import { createHmac, randomBytes } from 'node:crypto';
import WebSocket from 'ws';
import { requestJson } from '../fundingSources.js';
import { dec, onStep, positiveLevels } from './book.js';

function sign({ publicKey, secret }) {
  const nonce = randomBytes(16).toString('hex');
  const unix_ts = Math.floor(Date.now() / 1000);
  const signature = createHmac('sha256', secret).update(nonce + ':' + unix_ts).digest('hex');
  return { public_key: publicKey, nonce, unix_ts, signature };
}

export function qfexAdapter(network) {
  const domain = network === 'mainnet' ? 'qfex.com' : 'qfex.io';
  const rest = 'https://api.' + domain;
  const wsUrl = 'wss://trade.' + domain + '/';

  function exchange(connection, handle) {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(wsUrl, { handshakeTimeout: 5000, maxPayload: 1_000_000 });
      const timeout = setTimeout(() => finish(new Error('QFEX did not confirm the operation.')), 8000);
      function finish(error, data) {
        clearTimeout(timeout);
        ws.terminate();
        if (error) reject(error);
        else resolve(data);
      }
      const send = (type, params) => ws.send(JSON.stringify({ type, params }));
      ws.on('open', () => send('auth', { hmac: sign(connection) }));
      ws.on('error', () => finish(new Error('QFEX WebSocket is unavailable.')));
      ws.on('close', () => finish(new Error('QFEX closed the connection.')));
      ws.on('message', raw => {
        try {
          const message = JSON.parse(raw);
          if (message.err || message.authenticated === false) throw new Error('QFEX declined the request.');
          handle(message, send, value => finish(null, value));
        } catch {
          finish(new Error('QFEX could not confirm the request.'));
        }
      });
    });
  }

  function authenticatedGet(connection, path, params = {}) {
    const { public_key, nonce, unix_ts, signature } = sign(connection);
    return requestJson(rest, path, params, { headers: {
      'x-qfex-public-key': public_key, 'x-qfex-nonce': nonce,
      'x-qfex-timestamp': String(unix_ts), 'x-qfex-hmac-signature': signature,
    } });
  }

  async function validate({ publicKey, secret }) {
    if (!/^qfex_pub_[A-Za-z0-9_-]{8,150}$/.test(publicKey) ||
      typeof secret !== 'string' || secret.length < 8 || secret.length > 300) {
      throw new ConnectionError('Enter a QFEX API public key and secret.');
    }
    const [positions, account] = await Promise.all([
      authenticatedGet({ publicKey, secret }, '/user/positions'),
      exchange({ publicKey, secret }, (message, send, done) => {
        if (message.authenticated) send('subscribe', { channels: ['balances'] });
        const balance = message.balance_response ?? (message.channel === 'v4_balances' && message.contents?.[0]);
        const account = balance?.account_id ?? balance?.user_id;
        if (typeof account === 'string' && account) done(account);
      }),
    ]);
    if ((positions.data ?? positions).balance?.available_balance == null) throw new ConnectionError('QFEX balance is unavailable.');
    return account;
  }

  async function market(id, liveBook) {
    const asset = referenceAssetTicker('qfex', id);
    const category = qfexProductCategory(id);
    const symbol = asset + '-USD';
    const [ref, book] = await Promise.all([
      requestJson(rest, '/refdata', { ticker: symbol }),
      (async () => {
        const live = await liveBook?.();
        if (live) return live;
        const snapshot = await requestJson(rest, '/md/orderbook/' + symbol);
        return { time: Number(snapshot.timestamp), bids: positiveLevels(snapshot.bids), asks: positiveLevels(snapshot.asks) };
      })(),
    ]);
    const row = ref.data?.find(entry => entry.symbol === symbol && entry.status === 'ACTIVE');
    if (!row || row.base_asset !== asset || row.quote_asset !== 'USD' || row.product_category !== category ||
      (category !== 'EQUITY' && row.isolated_only) ||
      !row.order_time_in_force?.includes('IOC')) throw new Error('QFEX market is unavailable.');
    const tick = dec(row.tick_size);
    return {
      makerAllowed: row.order_types?.includes('ALO') && row.order_time_in_force.includes('GTC'),
      symbol, marketId: symbol, step: dec(row.lot_size), minimum: dec(row.min_quantity),
      radarTakerRate: category === 'EQUITY' ? 0.001 : 0.0005,
      ...book,
      priceLimit: (cap, side) => side === 'buy' ? onStep(cap, tick) : cap.div(tick).ceil().times(tick),
    };
  }

  async function accountState(connection, contract, inspect = false) {
    const [positions, orders] = await Promise.all([
      authenticatedGet(connection, '/user/positions'),
      exchange(connection, (message, send, done) => {
        if (message.authenticated) send('get_user_orders', { symbol: contract.symbol, limit: 100, offset: 0 });
        const response = message.all_orders_response;
        const rows = response?.orders ?? response;
        if (Array.isArray(rows)) done(rows.concat(response.twaps ?? []));
      }),
    ]);
    const data = positions.data ?? positions;
    const position = data.positions?.find(row => row.symbol === contract.symbol);
    const size = position?.position ?? 0;
    const available = data.balance?.available_balance;
    if (!(data.positions === null || Array.isArray(data.positions)) || available == null) throw new Error('QFEX account state is unavailable.');
    return {
      size: dec(size).toFixed(), available: dec(available).toFixed(),
      openOrders: orders.length > 0 || (position?.open_orders ?? 0) > 0, takerFee: null,
      ...(inspect && { working: Number(position?.open_orders ?? 0) > orders.length ? null : orders }),
    };
  }

  function submit(connection, leg, reduceOnly, id) {
    let sent = false;
    return exchange(connection, (message, send, done) => {
      if (message.authenticated) send('subscribe', { channels: ['order_responses'] });
      if ((message.subscribed === 'order_responses' || (message.type === 'subscribed' && message.channel === 'order_responses')) && !sent) {
        sent = true;
        send('add_order', {
          symbol: leg.symbol, side: leg.side.toUpperCase(), order_type: 'LIMIT', order_time_in_force: 'IOC',
          quantity: Number(leg.quantity), price: Number(leg.limit), reduce_only: reduceOnly, client_order_id: id,
        });
      }
      const order = message.order_response;
      if (order?.client_order_id !== id) return;
      if (order.status === 'REJECTED') return done({ id: order.order_id, size: '0', rejected: true });
      if (!['FILLED', 'CANCELLED', 'CANCELLED_STP'].includes(order.status)) return;
      const total = dec(order.quantity);
      if (!total.eq(leg.quantity)) throw new Error('QFEX order quantity did not match the request.');
      const size = total.minus(order.quantity_remaining);
      if (size.lt(0) || size.gt(leg.quantity)) throw new Error('Invalid QFEX fill size.');
      done({ id: order.order_id, size: size.toFixed() });
    });
  }

  function command(c, q, cancel) {
    let sent = false;
    return exchange(c, (msg, send, done) => {
      if (msg.authenticated) send('subscribe', { channels: ['order_responses'] });
      if (!sent && (msg.subscribed === 'order_responses' || (msg.type === 'subscribed' && msg.channel === 'order_responses'))) {
        sent = true;
        if (cancel) send('cancel_order', { symbol: q.symbol, order_id: q.receipt || q.id,
          cancel_order_id_type: q.receipt ? 'order_id' : 'client_order_id' });
        else send('add_order', { symbol: q.symbol, side: q.side.toUpperCase(), order_type: 'ALO',
          order_time_in_force: 'GTC', quantity: Number(q.quantity), price: Number(q.price),
          reduce_only: false, client_order_id: q.id });
      }
      const row = msg.order_response;
      if (row?.client_order_id !== q.id || row.symbol !== q.symbol) return;
      if (row.status === 'REJECTED') throw new Error('Rejected order.');
      if (row.order_id) done(row.order_id);
    });
  }
  const postQuote = (c, q) => command(c, q, false);
  const cancelQuote = (c, q) => command(c, q, true);
  async function settledQuote(c, q) {
    const result = await authenticatedGet(c, '/user/historic-orders', { client_order_id: q.id });
    const row = result.data.find(r => r.client_order_id === q.id && r.symbol === q.symbol && (!q.receipt || r.order_id === q.receipt));
    if (row?.terminal_status) return row.filled_qty;
  }

  return { validate, market, accountState, submit, makerState: accountState, postQuote, cancelQuote, settledQuote };
}
