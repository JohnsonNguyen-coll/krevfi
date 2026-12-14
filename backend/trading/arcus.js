import { ConnectionError } from './connectionErrors.js';
import { createPrivateKey, createPublicKey, sign } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { requestJson } from '../fundingSources.js';
import { dec, onStep, positiveLevels } from './book.js';

const pkcs8Prefix = Buffer.from('302e020100300506032b657004220420', 'hex');
const terminal = new Set(['FILLED', 'CANCELED', 'MARGIN_CANCELED', 'REJECTED']);
const normalizeKey = value => value?.replace(/^0x/i, '').toLowerCase();

function keyFromSeed(seed) {
  const hex = normalizeKey(seed);
  if (!/^[a-f0-9]{64}$/.test(hex)) throw new ConnectionError('Enter a 32-byte Arcus Ed25519 trading key.');
  return createPrivateKey({ key: Buffer.concat([pkcs8Prefix, Buffer.from(hex, 'hex')]), format: 'der', type: 'pkcs8' });
}

function integerUnits(value, step) {
  const units = dec(value).div(step);
  if (!units.isFinite() || !units.isInteger() || units.lte(0)) throw new Error('Arcus price or size precision changed. Request a new quote.');
  return units.toFixed(0);
}

export function arcusLimitOrder(connection, leg, market, reduceOnly, id, now = Date.now()) {
  const key = keyFromSeed(connection.seed);
  const apiKey = createPublicKey(key).export({ format: 'der', type: 'spki' }).subarray(-32).toString('hex');
  const timestamp = BigInt(now) * 1_000_000n;
  const goodTilTime = BigInt(now + 40 * 86_400_000) * 1000n;
  const address = connection.address.toLowerCase();
  const accountIndex = Number(connection.accountIndex);
  const buy = leg.side === 'buy';
  const p = integerUnits(leg.limit, market.tick);
  const q = integerUnits(leg.quantity, market.step);
  // The engine signs literal integers, including timestamps beyond JavaScript's safe integer range.
  const canonical = '{"ad":' + JSON.stringify(address) + ',"ai":' + accountIndex + ',"c":' + JSON.stringify(id) +
    ',"ct":' + timestamp + ',"g":' + goodTilTime * 1000n + ',"m":' + leg.marketId +
    ',"op":1,"p":' + p + ',"q":' + q + ',"r":' + Number(reduceOnly) + ',"s":' + Number(!buy) + ',"t":' + (leg.postOnly ? 3 : 2) + ',"v":1}';
  return {
    headers: {
      'Content-Type': 'application/json', 'X-API-Key': apiKey,
      'X-Timestamp': String(timestamp), 'X-Signature': sign(null, Buffer.from(canonical), key).toString('hex'),
    },
    body: JSON.stringify({
      address, accountIndex, clientId: id, marketId: leg.marketId, orderSide: buy ? 'BUY' : 'SELL',
      orderType: 'LIMIT', quantity: leg.quantity, price: leg.limit, timeInForce: leg.postOnly ? 'ALO' : 'IOC', reduceOnly,
      goodTilTime: String(goodTilTime), timestamp: String(timestamp),
    }),
  };
}

export function arcusAdapter(network, read = requestJson) {
  const host = network === 'mainnet' ? 'https://api.arcus.xyz' : 'https://api.testnet.arcus.xyz';
  const get = (path, params, options) => read(host, '/v1/' + path, params, options);
  const accountParams = connection => ({ address: connection.address, accountIndex: Number(connection.accountIndex) });

  async function validate(connection) {
    const { address, seed, accountIndex } = connection;
    if (!/^0x[a-f0-9]{40}$/i.test(address) || !/^[0-9]$/.test(accountIndex)) throw new ConnectionError('Enter an Arcus wallet and subaccount index (0–9).');
    const key = createPublicKey(keyFromSeed(seed)).export({ format: 'der', type: 'spki' }).subarray(-32).toString('hex');
    const [reply, account] = await Promise.all([
      get('apiKeys', { address }),
      get('account', accountParams(connection)).catch(error => {
        if (error.message === 'Upstream HTTP 403')
          throw new ConnectionError('Arcus denied access to this wallet. Check trading access on Arcus.', 'arcus_access', 403);
        throw error;
      }),
    ]);
    if (!Array.isArray(reply?.apiKeys) || !Array.isArray(account?.positions) || account.freeCollateral == null)
      throw new ConnectionError('Arcus did not return complete account data.', 'arcus_response', 502);
    const entries = reply.apiKeys.filter(row => normalizeKey(row.apiKey) === key && normalizeKey(row.address) === normalizeKey(address));
    if (!entries.length) throw new ConnectionError('Register this trading key for your Arcus wallet.', 'arcus_key');
    const scoped = entries.filter(row => row.allSubaccounts === true ||
      (row.accountIndex != null && String(row.accountIndex) === accountIndex));
    if (!scoped.length) throw new ConnectionError('Choose the subaccount index assigned to this Arcus key.', 'arcus_scope');
    if (scoped.some(row => row.permissions != null && (!Array.isArray(row.permissions) || row.permissions.length)))
      throw new ConnectionError('Use an Arcus trading key without withdrawal permission.', 'arcus_permissions');
    if (!scoped.some(row => row.status === 'ACTIVE' && (row.validUntil === 0 || row.validUntil === '0' ||
      (Number.isSafeInteger(Number(row.validUntil)) && Number(row.validUntil) > Date.now()))))
      throw new ConnectionError('Renew or activate the trading key in Arcus.', 'arcus_expiry');
    return address.toLowerCase() + ':' + accountIndex;
  }

  async function market(asset, liveBook) {
    const symbol = asset + '-USD';
    const [listing, book] = await Promise.all([get('markets'), (async () => {
      const live = await liveBook?.();
      if (live) return live;
      const snapshot = await get('l2OrderBook/' + encodeURIComponent(symbol), { nLevels: 50 });
      return { time: Number(snapshot.timestamp) / 1000, bids: positiveLevels(snapshot.bids), asks: positiveLevels(snapshot.asks) };
    })()]);
    const row = listing.markets.find(item => item.status === 'ONLINE' && item.marketDisplayName === symbol && item.baseAsset === asset && item.quoteAsset === 'USD');
    if (!row || !Number.isSafeInteger(row.marketId)) throw new Error('Arcus market is unavailable.');
    const tick = dec(row.tickSize);
    return {
      symbol, marketId: row.marketId, tick, step: dec(row.stepSize), minimum: dec(row.minOrderSize),
      minimumNotional: row.minOrderNotional, maximum: row.maxOrderSize,
      radarTakerRate: Number(row.effectiveTakerFeePpm ?? row.baseTakerFeePpm) / 1_000_000, ...book,
      priceLimit(cap, side) {
        let price = cap;
        const tiers = row.tickTiers ?? [];
        for (let attempt = 0; attempt <= tiers.length; attempt++) {
          const band = tiers.find(item => item.upToPrice == null || price.lte(item.upToPrice));
          const bandTick = dec(band?.tick ?? tick);
          const rounded = side === 'buy' ? onStep(cap, bandTick) : cap.div(bandTick).ceil().times(bandTick);
          if (rounded.eq(price)) return rounded;
          price = rounded;
        }
        throw new Error('Arcus tick tier changed. Request a new quote.');
      },
    };
  }

  async function accountState(connection, contract, inspect = false) {
    const params = accountParams(connection);
    const [account, active] = await Promise.all([
      get('account', params),
      get('openOrders', { ...params, market: contract.symbol, limit: inspect ? 10 : 1 }),
    ]);
    if (!Array.isArray(account.positions) || !Array.isArray(active.orders) || account.freeCollateral == null) {
      throw new Error('Arcus account state is unavailable.');
    }
    const position = account.positions.find(row => row.marketDisplayName === contract.symbol);
    return { size: position?.size ?? '0', available: account.freeCollateral, openOrders: active.orders.length > 0, takerFee: null,
      ...(inspect && { working: active.orders }) };
  }

  async function submit(connection, leg, reduceOnly, id, currentMarket) {
    const options = arcusLimitOrder(connection, leg, currentMarket, reduceOnly, id);
    const placed = await get('placeOrder', {}, { method: 'POST', ...options });
    if (typeof placed.orderId !== 'string' || placed.clientId !== id) throw new Error('Arcus order acknowledgement needs reconciliation.');
    const params = accountParams(connection);
    for (let attempt = 0; attempt < 4; attempt++) {
      const order = await get('order/' + encodeURIComponent(placed.orderId), params).catch(() => null);
      if (order?.clientId === id && (!order.orderId || order.orderId === placed.orderId) && terminal.has(order.status)) {
        const size = dec(order.filledSize);
        if (size.isFinite() && size.gte(0) && size.lte(leg.quantity)) {
          return { id: placed.orderId, size: size.toFixed(), price: order.avgFillPrice, rejected: order.status === 'REJECTED' };
        }
      }
      await delay(450);
    }
    throw new Error('Arcus did not confirm the order; check its positions and order history.');
  }

  async function postQuote(c, q, market) {
    const options = arcusLimitOrder(c, { ...q, limit: q.price, postOnly: true }, market, false, q.id);
    const row = await get('placeOrder', {}, { ...options, method: 'POST' });
    if (row.clientId !== q.id || !row.orderId) throw new Error('Unconfirmed Arcus order.');
    return row.orderId;
  }
  async function cancelQuote(c, q) {
    const key = keyFromSeed(c.seed);
    const timestamp = String(BigInt(Date.now()) * 1000000n);
    const address = c.address.toLowerCase();
    const accountIndex = Number(c.accountIndex);
    const payload = '{"ad":' + JSON.stringify(address) + ',"ai":' + accountIndex + ',"c":' + JSON.stringify(q.id)
      + ',"ct":' + timestamp + ',"m":' + q.marketId + ',"op":2,"v":1}';
    await get('cancelOrder', {}, { method: 'POST', headers: {
      'Content-Type': 'application/json', 'X-Timestamp': timestamp,
      'X-API-Key': createPublicKey(key).export({ format: 'der', type: 'spki' }).subarray(-32).toString('hex'),
      'X-Signature': sign(null, Buffer.from(payload), key).toString('hex'),
    }, body: JSON.stringify({ address, accountIndex, kind: 'clientId', clientId: q.id, marketId: q.marketId, timestamp }) });
  }
  async function settledQuote(c, q) {
    const params = accountParams(c);
    const row = q.receipt ? await get('order/' + encodeURIComponent(q.receipt), params)
      : (await get('orders', { ...params, market: q.symbol, limit: 100 })).orders.find(r => r.clientId === q.id);
    if (row?.clientId === q.id && (!q.receipt || !row.orderId || row.orderId === q.receipt) && terminal.has(row.status)) return row.filledSize;
  }

  return { validate, market, accountState, submit, makerState: accountState, postQuote, cancelQuote, settledQuote };
}
