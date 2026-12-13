import { ConnectionError } from './connectionErrors.js';
import { createPrivateKey, createPublicKey, sign } from 'node:crypto';
import bs58 from 'bs58';
import { requestJson } from '../fundingSources.js';
import { dec, onStep, positiveLevels } from './book.js';

const host = 'https://tradingapi.bullet.xyz';
const pkcs8Prefix = Buffer.from('302e020100300506032b657004220420', 'hex');
const accountShape = /^(?:[1-9A-HJ-NP-Za-km-z]{32,50}|bullet1[a-z0-9]{30,70})$/;

function delegateKey(value) {
  if (!/^(?:0x)?[0-9a-f]{64}$/i.test(value)) throw new ConnectionError('Enter the 32-byte Bullet delegate seed in hex.');
  return createPrivateKey({ key: Buffer.concat([pkcs8Prefix, Buffer.from(value.replace(/^0x/i, ''), 'hex')]), format: 'der', type: 'pkcs8' });
}

function publicKey(key) {
  return createPublicKey(key).export({ format: 'der', type: 'spki' }).subarray(-32);
}

function encodeDecimal(value) {
  const number = dec(value);
  const scale = number.decimalPlaces();
  if (!number.isFinite() || number.lte(0) || scale > 28) throw new Error('Invalid Bullet price or size.');
  const units = BigInt(number.toFixed(scale).replace('.', ''));
  if (units >= 1n << 96n) throw new Error('Bullet order amount exceeds the supported range.');
  const bytes = Buffer.alloc(16);
  bytes.writeUInt32LE(scale << 16);
  bytes.writeUInt32LE(Number(units >> 64n), 4);
  bytes.writeBigUInt64LE(BigInt.asUintN(64, units), 8);
  return bytes;
}

export function signBulletOrder(seed, chainHash, leg, reduceOnly, clientId, timestamp = Date.now()) {
  if (!/^(?:0x)?[0-9a-f]{64}$/i.test(chainHash) || !Number.isInteger(leg.marketId) || leg.marketId <= 0 || leg.marketId > 65535) {
    throw new Error('Bullet market configuration is unavailable.');
  }
  const hash = Buffer.from(chainHash.replace(/^0x/i, ''), 'hex');
  const key = delegateKey(seed);

  // Borsh RuntimeCall::Exchange / User / PlaceOrders with one order.
  const call = Buffer.from([7, 0, 20, 0, 0, 1, 0, 0, 0]);
  call.writeUInt16LE(leg.marketId, 3);
  const flags = Buffer.from([leg.side === 'sell' ? 1 : 0, leg.postOnly ? 1 : 3, reduceOnly ? 1 : 0, 1]);
  const orderId = Buffer.alloc(8);
  orderId.writeBigUInt64LE(clientId);
  // No stop, no replace, no subaccount override. The delegate resolves to its parent.
  const tail = Buffer.alloc(46);
  tail[3] = 2; // UniquenessData::Window
  tail.writeBigUInt64LE(BigInt(timestamp), 4);
  tail.writeBigUInt64LE(1n << 48n, 20); // Max fee, low half of the u128 field.
  hash.copy(tail, 37, 0, 8);
  let unsigned;
  if (leg.cancelClient) {
    call[2] = 22; // UserAction::CancelOrders, None order_id, Some client_order_id.
    unsigned = Buffer.concat([call, Buffer.from([0, 1]), orderId, tail.subarray(2)]);
  } else {
    unsigned = Buffer.concat([call, encodeDecimal(leg.limit), encodeDecimal(leg.quantity), flags, orderId, tail]);
  }
  const version = Buffer.from([0]);
  const signature = sign(null, Buffer.concat([version, unsigned, hash]), key);
  return Buffer.concat([version, signature, publicKey(key), unsigned]).toString('base64');
}

export function bulletAdapter() {
  const read = (path, params) => requestJson(host, path, params);

  async function validate(connection) {
    if (!accountShape.test(connection.ownerAddress)) throw new ConnectionError('Enter your Bullet main account address.');
    const delegate = bs58.encode(publicKey(delegateKey(connection.delegateSeed)));
    if (delegate === connection.ownerAddress)
      throw new ConnectionError('Use a separate delegate key, never the main wallet key.', 'bullet_main_key');
    const [registration, account] = await Promise.all([
      read('/api/v1/delegateOf', { address: delegate }).catch(error => {
        if (['Upstream HTTP 400', 'Upstream HTTP 404'].includes(error.message))
          throw new ConnectionError('Bullet does not recognize this delegate. Register it under Delegate Accounts.', 'bullet_delegate');
        throw error;
      }),
      read('/fapi/v3/account', { address: connection.ownerAddress }).catch(error => {
        if (['Upstream HTTP 400', 'Upstream HTTP 404'].includes(error.message))
          throw new ConnectionError('Check the main account address in Bullet. Do not enter the delegate address.', 'bullet_account');
        throw error;
      }),
    ]);
    const expires = Number(registration.expiresAt);
    const now = expires >= 1e12 ? Date.now() : Math.floor(Date.now() / 1000);
    if (registration.parent !== connection.ownerAddress)
      throw new ConnectionError('This Bullet delegate belongs to another account.', 'bullet_owner');
    if (registration.expiresAt != null && (!Number.isFinite(expires) || expires <= now))
      throw new ConnectionError('Renew the expired Bullet delegate.', 'bullet_expired');
    if (account.availableBalance == null) throw new ConnectionError('Bullet account state is unavailable.');
    return registration.parent;
  }

  async function market(asset, liveBook) {
    const symbol = asset + '-USD';
    const [listing, book] = await Promise.all([
      read('/fapi/v1/exchangeInfo'),
      (async () => {
        const live = await liveBook?.();
        if (live) return live;
        const { bids, asks, T } = await read('/fapi/v1/depth', { symbol, limit: 50 });
        return { time: Number(T) / 1_000, bids: positiveLevels(bids), asks: positiveLevels(asks) };
      })(),
    ]);
    const row = listing.symbols?.find(item => item.symbol === symbol && item.baseAsset === asset && item.quoteAsset === 'USD'
      && item.status === 'TRADING' && item.timeInForce?.includes('IOC'));
    if (!Number.isSafeInteger(row?.marketId) || !/^(?:0x)?[0-9a-f]{64}$/i.test(listing.chainHash)) {
      throw new Error('Bullet market is unavailable.');
    }
    const tick = dec(row.filters.find(filter => filter.filterType === 'PRICE_FILTER')?.tickSize);
    const lot = row.filters.find(filter => filter.filterType === 'LOT_SIZE');
    return {
      ...book, symbol, marketId: row.marketId, chainHash: listing.chainHash, step: dec(lot.stepSize), minimum: dec(lot.minQty),
      radarTakerRate: Number(row.takerFeeBps?.[0]) / 10_000,
      priceLimit: (cap, side) => side === 'buy' ? onStep(cap, tick) : cap.div(tick).ceil().mul(tick),
    };
  }

  async function accountState(connection, contract, inspect = false) {
    const address = connection.ownerAddress;
    const [account, positions, orders] = await Promise.all([
      read('/fapi/v3/account', { address }),
      read('/fapi/v2/positionRisk', { address, symbol: contract.symbol }),
      read('/fapi/v1/openOrders', { address, symbol: contract.symbol }),
    ]);
    if (account.availableBalance == null || !Array.isArray(positions) || !Array.isArray(orders)) throw new Error('Bullet account state is unavailable.');
    const matches = positions.filter(row => row.symbol === contract.symbol && !dec(row.positionAmt).isZero());
    if (matches.length > 1 || matches.some(row => row.marginType?.toLowerCase() === 'isolated')) throw new Error('Bullet pairing requires a cross-margin position.');
    return { size: matches[0]?.positionAmt ?? '0', available: account.availableBalance, openOrders: orders.length > 0, takerFee: null,
      ...(inspect && { working: orders }) };
  }

  async function submit(connection, leg, reduceOnly, id, market) {
    const clientId = BigInt('0x' + id.slice(0, 16));
    const body = signBulletOrder(connection.delegateSeed, market.chainHash, leg, reduceOnly, clientId);
    const submission = await requestJson(host, '/tx/submit', {}, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ body }),
    });
    if (typeof submission.id !== 'string' || !submission.id.trim()) throw new Error('Bullet submission needs reconciliation.');

    for (let attempt = 0; attempt < 4; attempt++) {
      const history = await read('/fapi/v1/orderHistory', { address: connection.ownerAddress, symbol: leg.symbol, limit: 30 });
      const order = history.data?.find(row => row.symbol === leg.symbol && row.txHashes?.includes(submission.id)
        && row.side?.toLowerCase() === leg.side && row.origQty != null && dec(row.origQty).eq(leg.quantity));
      if (order && ['FILLED', 'CANCELED', 'EXPIRED'].includes(order.status)) {
        const size = dec(order.executedQty);
        if (size.isFinite() && size.gte(0) && size.lte(leg.quantity)) return { size: size.toFixed(), id: String(order.id) };
        break;
      }
      await new Promise(resolveDelay => setTimeout(resolveDelay, 400));
    }
    throw new Error('Bullet IOC fill needs reconciliation.');
  }

  const clientId = q => BigInt('0x' + q.id.slice(0, 12));
  async function write(c, q, cancelClient) {
    const body = signBulletOrder(c.delegateSeed, q.chainHash,
      { ...q, limit: q.price, postOnly: true, cancelClient }, false, clientId(q));
    const result = await requestJson(host, '/tx/submit', {}, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ body }),
    });
    if (!result.id) throw new Error('Unconfirmed Bullet request.');
    return result.id;
  }
  const postQuote = (c, q) => write(c, q, false);
  const cancelQuote = (c, q) => write(c, q, true);
  async function settledQuote(c, q) {
    const params = { address: c.ownerAddress, symbol: q.symbol, limit: 100 };
    const orders = await read('/fapi/v1/allOrders', params);
    const row = orders.data.find(r => q.receipt && r.txHashes?.includes(q.receipt) && r.symbol === q.symbol
      && r.side?.toLowerCase() === q.side && dec(r.origQty).eq(q.quantity));
    if (['FILLED', 'CANCELED', 'EXPIRED'].includes(row?.status)) return row.executedQty;
  }

  return { validate, market, accountState, submit, makerState: accountState, postQuote, cancelQuote, settledQuote };
}
