import { sessionSigner } from './sessionSigner.js';
import { ConnectionError } from './connectionErrors.js';
import { encodeAbiParameters, keccak256, stringToHex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { requestJson } from '../fundingSources.js';
import { dec, onStep, positiveLevels } from './book.js';

const action = keccak256(stringToHex('RISE_PERPS_PLACE_ORDER_V1'));
const fields = [
  { name: 'account', type: 'address' }, { name: 'target', type: 'address' }, { name: 'hash', type: 'bytes32' },
  { name: 'nonceAnchor', type: 'uint48' }, { name: 'nonceBitmap', type: 'uint8' }, { name: 'deadline', type: 'uint32' },
];
const hashInputs = ['bytes32', 'uint8', 'uint88', 'uint16', 'uint64', 'uint16'].map(type => ({ type }));
const wad = '1000000000000000000';

function units(value, step, maximum) {
  const number = dec(value).div(step);
  if (!number.isInteger() || number.lte(0) || number.gt(maximum)) throw new Error('RISEx price or size is outside the supported market steps.');
  return number.toNumber();
}

export async function riseLimitOrder(connection, leg, market, reduceOnly, id, auth, now = Date.now()) {
  const client = BigInt('0x' + id.slice(0, 16)) || 1n;
  const size = units(leg.quantity, market.step, 0xffffffff);
  const price = units(leg.limit, market.tick, 0xffffff);
  const side = Number(leg.side === 'sell');
  const flags = side | (reduceOnly ? 4 : 0) | 32 | (leg.postOnly ? 2 : 3 << 6);
  const data = (BigInt(leg.marketId) << 70n) | (BigInt(size) << 38n) | (BigInt(price) << 14n) | (BigInt(flags) << 6n) | 2n;
  const hash = keccak256(encodeAbiParameters(hashInputs, [action, 5, data, 0, client, 0]));
  return {
    market_id: leg.marketId, size_steps: size, price_ticks: price, side,
    order_type: 1, time_in_force: leg.postOnly ? 0 : 3, ...(leg.postOnly && { post_only: true }),
    reduce_only: reduceOnly, client_order_id: client.toString(), permit: await permit(connection, hash, auth, now),
  };
}

async function permit(connection, hash, auth, now) {
  const signer = privateKeyToAccount(connection.agentKey);
  const bitmap = Number(auth.nonce.current_bitmap_index);
  if (!Number.isInteger(bitmap) || bitmap < 0 || bitmap > 208) throw new Error('RISEx nonce is unavailable.');
  const anchor = BigInt(auth.nonce.nonce_anchor) + (bitmap === 208 ? 1n : 0n);
  const nonceBitmap = bitmap === 208 ? 0 : bitmap;
  const deadline = Math.floor(now / 1000) + 30;
  const signature = await signer.signTypedData({
    domain: auth.domain, primaryType: 'VerifyWitness', types: { VerifyWitness: fields },
    message: { account: connection.account, target: auth.router, hash, nonceAnchor: Number(anchor), nonceBitmap, deadline },
  });
  return {
    account: connection.account, signer: signer.address, nonce_anchor: anchor.toString(), nonce_bitmap_index: nonceBitmap,
    deadline, signature: Buffer.from(signature.slice(2), 'hex').toString('base64'),
  };
}

export function riseAdapter(network, read = requestJson) {
  const host = network === 'mainnet' ? 'https://api.rise.trade' : 'https://api.testnet.rise.trade';
  const chainId = network === 'mainnet' ? 4153 : 11155931;
  async function call(path, params, options) {
    const reply = await read(host, '/v1/' + path, params, options);
    if (!reply?.data) {
      if (path === 'auth/session-key-status')
        throw new ConnectionError('RISEx did not return session key status. Retry verification.', 'rise_status', 502);
      throw new Error('RISEx response needs verification.');
    }
    return reply.data;
  }

  async function validate(connection) {
    const { account, agentKey } = connection;
    if (!/^0x[a-f0-9]{40}$/i.test(account) || !/^0x[a-f0-9]{64}$/i.test(agentKey)) throw new ConnectionError('Enter a RISEx account and registered session key.');
    const signer = sessionSigner(agentKey, 'RISEx').address;
    if (signer.toLowerCase() === account.toLowerCase()) throw new ConnectionError('Use a separate RISEx session key.');
    const key = await call('auth/session-key-status', { account, signer });
    const active = key.status === 1 || key.status === '1' || key.status === 'Active';
    if (!active || /^(revoked|expired|inactive|notexist)$/i.test(key.status_description))
      throw new ConnectionError('Register an active RISEx session key for this account and network.', 'rise_session');
    if (key.expiration != null && !(Number(key.expiration) > Math.floor(Date.now() / 1000)))
      throw new ConnectionError('Renew the expired RISEx session key.', 'rise_expired');
    return account.toLowerCase();
  }

  async function market(asset, liveBook) {
    const [listing, live] = await Promise.all([call('markets'), liveBook?.()]);
    const { markets } = listing;
    const symbol = asset + '/USDC';
    const row = markets.find(item => item.active && !item.post_only && item.display_base_asset_symbol === symbol && item.config?.name === symbol);
    if (!row) throw new Error('RISEx market is unavailable for pairing.');
    const marketId = Number(row.market_id);
    if (!Number.isInteger(marketId) || marketId < 0 || marketId > 65535) throw new Error('Invalid RISEx market identifier.');
    let book = live;
    if (!book) {
      const time = Date.now();
      const snapshot = await call('orderbook', { market_id: marketId, limit: 50 });
      if (String(snapshot.market_id) !== String(marketId)) throw new Error('RISEx order book did not match the market.');
      const levels = side => positiveLevels(snapshot[side].map(level => [level.price, level.quantity]));
      book = { time, bids: levels('bids'), asks: levels('asks') };
    }
    const tick = dec(row.config.step_price);
    const step = dec(row.config.step_size);
    return {
      symbol, marketId, tick, step, reduceOnly: row.reduce_only, ...book,
      minimum: dec(row.config.min_order_size), maximum: row.max_position_size,
      priceLimit: (cap, side) => side === 'buy' ? onStep(cap, tick) : cap.div(tick).ceil().times(tick),
    };
  }

  async function accountState(connection, market, inspect = false) {
    const { account } = connection;
    const [portfolio, active] = await Promise.all([
      call('portfolio/details', { account }),
      call('orders/open', { account, market_id: market.marketId, limit: inspect ? 10 : 1 }),
    ]);
    if (!Array.isArray(portfolio.positions) || !Array.isArray(active.orders) || portfolio.summary?.free_collateral == null) {
      throw new Error('RISEx account state is unavailable.');
    }
    const position = portfolio.positions.find(row => String(row.market_id) === String(market.marketId));
    return { size: position?.size ?? '0', available: portfolio.summary.free_collateral, openOrders: active.orders.length > 0, takerFee: null,
      ...(inspect && { working: active.orders }) };
  }

  async function auth(connection) {
    const [domain, config, nonce] = await Promise.all([
      call('auth/eip712-domain'), call('system/config'), call('nonce-state/' + connection.account),
    ]);
    const router = config.addresses?.router;
    if (Number(domain.chain_id) !== chainId || Number(config.chain?.chain_id) !== chainId ||
      domain.verifying_contract?.toLowerCase() !== config.addresses?.auth?.toLowerCase() || !router || config.is_maintenance_mode) {
      throw new Error('RISEx authorization settings changed or trading is under maintenance.');
    }
    return {
      domain: { name: domain.name, version: domain.version, chainId, verifyingContract: domain.verifying_contract },
      nonce, router,
    };
  }

  async function submit(connection, leg, reduceOnly, id, currentMarket) {
    const input = await riseLimitOrder(connection, leg, currentMarket, reduceOnly, id, await auth(connection));
    const order = await call('orders/place', {}, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input),
    });
    if (leg.postOnly) {
      if (!order.order_id) throw new Error('Unconfirmed RISEx order.');
      return order.order_id;
    }
    if (typeof order.order_id !== 'string' || !/^\d+$/.test(order.filled_quantity)) {
      throw new Error('RISEx IOC acknowledgement needs reconciliation.');
    }
    const size = dec(order.filled_quantity).div(wad);
    if (size.gt(leg.quantity)) throw new Error('RISEx IOC fill exceeded the requested size.');
    return { id: order.order_id, size: size.toFixed(), price: order.avg_filled_price ? dec(order.avg_filled_price).div(wad).toFixed() : undefined };
  }

  const postQuote = (c, q, market) => submit(c, { ...q, limit: q.price, postOnly: true }, false, q.id, market);
  const matches = q => row => row.client_order_id === String(BigInt('0x' + q.id.slice(0, 16)) || 1n)
    && (!q.receipt || (row.order_id ?? row.id) === q.receipt);
  async function cancelQuote(c, q) {
    const open = await call('orders/open', { account: c.account, market_id: q.marketId, limit: 100 });
    const row = open.orders.find(matches(q));
    if (!row) return;
    const hash = keccak256(encodeAbiParameters(['bytes32', 'uint256', 'uint256'].map(type => ({ type })),
      [keccak256(stringToHex('RISE_PERPS_CANCEL_ORDER_V1')), BigInt(q.marketId), BigInt(row.resting_order_id)]));
    const body = { market_id: q.marketId, order_id: row.order_id, permit: await permit(c, hash, await auth(c), Date.now()) };
    await call('orders/cancel', {}, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  }
  async function settledQuote(c, q) {
    const history = await call('orders', { account: c.account, market_id: q.marketId, limit: 100 });
    const row = history.orders.find(matches(q));
    if (['ORDER_STATUS_FILLED', 'ORDER_STATUS_CANCELLED'].includes(row?.status)) return row.filled_size;
  }

  return { validate, market, accountState, submit, makerState: accountState, postQuote, cancelQuote, settledQuote };
}
