import { ConnectionError, connectionFailure } from './connectionErrors.js';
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

function signedHeaders(connection) {
  const { public_key, nonce, unix_ts, signature } = sign(connection);
  return {
    'x-qfex-public-key': public_key, 'x-qfex-nonce': nonce,
    'x-qfex-timestamp': String(unix_ts), 'x-qfex-hmac-signature': signature,
  };
}

function upgradeFailure(status) {
  if (status === 401) return new ConnectionError(
    'QFEX rejected WebSocket authentication during connection. Check the key pair and network.', 'qfex_upgrade_auth', 403);
  if (status === 403) return new ConnectionError(
    'QFEX blocked the trading connection. Check account permissions and IP restrictions.', 'qfex_upgrade_access', 403);
  if (status === 429) return new ConnectionError(...socketErrors.get('RateLimited'));
  if (status === 451) return connectionFailure(new Error('Upstream HTTP 451'), 'qfex');
  return new ConnectionError('QFEX did not accept the WebSocket upgrade.', 'qfex_upgrade_failed', 502);
}

const socketErrors = new Map([
  ['PermissionDenied', ['QFEX denied WebSocket access. Check permissions and account scope.', 'qfex_ws_permission', 403]],
  ['RateLimited', ['QFEX rate limit reached. Retry shortly.', 'qfex_rate_limit', 429]],
  ['KycRequired', ['Complete identity verification on QFEX first.', 'qfex_kyc', 403]],
  ['TncRequired', ['Review the latest terms on QFEX first.', 'qfex_terms', 403]],
  ['ServerError', ['QFEX reported a server error. Retry shortly.', 'qfex_server', 502]],
]);

export function qfexAdapter(network, Socket = WebSocket) {
  const domain = network === 'mainnet' ? 'qfex.com' : 'qfex.io';
  const rest = 'https://api.' + domain;
  const wsUrl = 'wss://trade.' + domain + '/';

  function exchange(connection, handle) {
    return new Promise((resolve, reject) => {
      // QFEX checks both the HTTP upgrade and the subsequent auth frame with separate nonces.
      const ws = new Socket(wsUrl, {
        handshakeTimeout: 5000, maxPayload: 1_000_000, followRedirects: false,
        headers: signedHeaders(connection),
      });
      let settled = false;
      const timeout = setTimeout(() => finish(new ConnectionError('QFEX WebSocket timed out.', 'qfex_ws_timeout', 504)), 8000);
      function finish(error, data) {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        ws.terminate();
        if (error) reject(error);
        else resolve(data);
      }
      const send = (type, params) => ws.send(JSON.stringify({ type, params }));
      ws.on('unexpected-response', (_, response) => {
        finish(upgradeFailure(response.statusCode));
        response.destroy();
      });
      ws.on('open', () => send('auth', { hmac: sign(connection) }));
      ws.on('error', () => finish(new ConnectionError('Cannot reach the QFEX trading WebSocket.', 'qfex_ws_unavailable', 502)));
      ws.on('close', () => finish(new ConnectionError('QFEX closed the trading WebSocket before confirmation.', 'qfex_ws_closed', 502)));
      ws.on('message', raw => {
        try {
          const message = JSON.parse(raw);
          if (message.err) {
            // QFEX may echo the original request. Never forward raw errors.
            const details = socketErrors.get(message.err.error_code);
            return finish(details ? new ConnectionError(...details)
              : new ConnectionError('QFEX rejected the WebSocket request.', 'qfex_ws_rejected'));
          }
          if (message.authenticated === false) return finish(new ConnectionError(
            'QFEX rejected WebSocket authentication. Check the key pair and network.', 'qfex_ws_auth'));
          handle(message, send, value => finish(null, value));
        } catch {
          finish(new ConnectionError('Unexpected QFEX WebSocket response.', 'qfex_ws_response', 502));
        }
      });
    });
  }

  function authenticatedGet(connection, path, params = {}) {
    return requestJson(rest, path, params, { headers: signedHeaders(connection) });
  }

  async function validate({ publicKey, secret }) {
    if (!/^qfex_pub_[A-Za-z0-9_-]{8,150}$/.test(publicKey) ||
      typeof secret !== 'string' || secret.length < 8 || secret.length > 300) {
      throw new ConnectionError('Enter a QFEX API public key and secret.');
    }
    const credentials = { publicKey, secret };
    async function read(path, permission) {
      try {
        const response = await authenticatedGet(credentials, path, { api_version: '2026-10-29' });
        return response?.data ?? response;
      } catch (error) {
        if (error.message === 'Upstream HTTP 403') throw new ConnectionError(
          'QFEX denied ' + permission + '. Check primary account access and IP restrictions.', 'qfex_permissions', 403);
        if (error.message === 'Upstream HTTP 401') throw new ConnectionError(
          'QFEX rejected REST authentication. Check the key pair and network.', 'qfex_rest_auth');
        throw connectionFailure(error, 'qfex');
      }
    }

    // A cold WebSocket balance snapshot may be empty. Use the explicit account list
    // for identity and verify the trading socket independently without placing orders.
    const [positions, balances] = await Promise.all([
      read('/user/positions', 'View positions'),
      read('/user/subaccounts/balance', 'View balance'),
      exchange(credentials, (message, send, done) => {
        if (message.authenticated === true) done(true);
      }),
    ]);
    if (positions?.balance?.available_balance == null)
      throw new ConnectionError('QFEX did not return an available balance.', 'qfex_balance', 502);
    if (!Array.isArray(balances?.accounts))
      throw new ConnectionError('Unexpected QFEX account list.', 'qfex_accounts', 502);
    const primary = balances.accounts.filter(row => row?.is_master === true);
    if (!primary.length) throw new ConnectionError(
      'Select the primary account when creating the QFEX key.', 'qfex_primary');
    const id = primary[0].account_id;
    if (primary.length !== 1 || typeof id !== 'string' ||
        !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id) || /^0{8}-(?:0{4}-){3}0{12}$/.test(id))
      throw new ConnectionError('QFEX did not identify a unique primary account.', 'qfex_identity', 502);
    return id.toLowerCase();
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
      if (!sent || order?.client_order_id !== id || order.symbol !== leg.symbol || (order.side && order.side !== leg.side.toUpperCase())) return;
      if (order.status === 'REJECTED') return done({ id: order.order_id, size: '0', rejected: true });
      if (!['FILLED', 'CANCELLED', 'CANCELLED_STP', 'IOC_CANCELLED', 'IOC_PARTIALLY_FILLED', 'EXPIRED'].includes(order.status)) return;
      const total = dec(order.quantity);
      if (!total.eq(leg.quantity)) throw new Error('QFEX order quantity did not match the request.');
      const size = total.minus(order.quantity_remaining);
      if (!size.isFinite() || size.lt(0) || size.gt(leg.quantity) ||
          (order.status === 'FILLED' && !size.eq(total)) ||
          (order.status === 'IOC_PARTIALLY_FILLED' && (size.isZero() || size.eq(total)))) throw new Error('Invalid QFEX fill size.');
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
      if (!sent || row?.client_order_id !== q.id || row.symbol !== q.symbol || (cancel && q.receipt && row.order_id !== q.receipt)) return;
      if (cancel && row.status === 'ACK') return;
      const accepted = cancel ? ['CANCELLED', 'CANCELLED_STP', 'FILLED', 'EXPIRED'] : ['ACK', 'FILLED'];
      if (!row.order_id || !accepted.includes(row.status)) throw new Error('Unconfirmed QFEX order.');
      done(row.order_id);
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
