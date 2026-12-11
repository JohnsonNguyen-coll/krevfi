import { privateKeyToAccount } from 'viem/accounts';
import { amount, requestJson } from '../fundingSources.js';
import { dec, onStep, positiveLevels } from './book.js';

const host = 'https://api.reya.xyz';
const exchangeId = 2;
const chainId = 1729;
const domain = { name: 'Reya', version: '1', verifyingContract: '0xfc8c96be87da63cecddbf54abfa7b13ee8044739' };
const orderFields = [
  ['accountId', 'uint128'], ['marketId', 'uint128'], ['exchangeId', 'uint128'], ['orderType', 'uint8'],
  ['quantity', 'int256'], ['limitPrice', 'uint256'], ['triggerPrice', 'uint256'], ['timeInForce', 'uint8'],
  ['clientOrderId', 'uint64'], ['reduceOnly', 'bool'], ['postOnly', 'bool'], ['expiresAfter', 'uint256'],
  ['signer', 'address'], ['nonce', 'uint256'],
].map(([name, type]) => ({ name, type }));
const types = {
  Order: [{ name: 'verifyingChainId', type: 'uint256' }, { name: 'deadline', type: 'uint256' }, { name: 'order', type: 'OrderDetails' }],
  OrderDetails: orderFields,
};
const address = /^0x[0-9a-f]{40}$/i;

function ownerAddress(connection) {
  if (!address.test(connection.ownerWallet)) throw new Error('Enter the wallet that owns the Reya account.');
  return connection.ownerWallet.toLowerCase();
}

function accountNumber(connection) {
  const id = amount(connection.accountId);
  if (!/^\d+$/.test(connection.accountId) || !Number.isSafeInteger(id) || id < 1) throw new Error('Enter the Reya perp account ID.');
  return id;
}

function e18(value) {
  const scaled = dec(value).mul('1e18');
  if (!scaled.isInteger() || scaled.lte(0)) throw new Error('Invalid Reya order size or price.');
  return BigInt(scaled.toFixed());
}

export async function signReyaOrder(connection, leg, reduceOnly, clientOrderId, nonce, deadline) {
  const signer = privateKeyToAccount(connection.agentKey);
  const accountId = accountNumber(connection);
  const isBuy = leg.side === 'buy';
  const signature = await signer.signTypedData({
    domain, types, primaryType: 'Order',
    message: {
      verifyingChainId: BigInt(chainId), deadline: BigInt(deadline),
      order: {
        accountId: BigInt(accountId), marketId: BigInt(leg.marketId), exchangeId: BigInt(exchangeId), orderType: 0,
        quantity: e18(leg.quantity) * (isBuy ? 1n : -1n), limitPrice: e18(leg.limit), triggerPrice: 0n,
        timeInForce: 1, clientOrderId, reduceOnly, postOnly: false, expiresAfter: 0n, signer: signer.address, nonce,
      },
    },
  });
  return {
    accountId, symbol: leg.symbol, exchangeId, isBuy, limitPx: leg.limit, qty: leg.quantity,
    orderType: 'LIMIT', timeInForce: 'IOC', reduceOnly, postOnly: false, clientOrderId: clientOrderId.toString(),
    signature, nonce: nonce.toString(), signerWallet: signer.address, deadline,
  };
}

export function reyaAdapter() {
  const nonces = new Map();
  const get = (path, query) => requestJson(host, '/v2/' + path, query);
  const wallet = (owner, resource, query) => get('wallet/' + owner + '/' + resource, query);

  async function validate(connection) {
    const owner = ownerAddress(connection);
    const id = accountNumber(connection);
    const signer = privateKeyToAccount(connection.agentKey).address.toLowerCase();
    const [accounts, permissions] = await Promise.all([
      wallet(owner, 'accounts'),
      requestJson(host, '/api/trading/wallet/' + owner + '/apiWalletStatus'),
    ]);
    if (signer === owner || !Array.isArray(permissions.enabledApiWallets)
        || !permissions.enabledApiWallets.some(value => typeof value === 'string' && value.toLowerCase() === signer)) {
      throw new Error('Authorize the generated signer on Reya first.');
    }
    if (!accounts.some(row => row.accountId === id && ['MAINPERP', 'SUBPERP', 'AGENTPERP'].includes(row.type))) {
      throw new Error('The selected perp account does not belong to this Reya wallet.');
    }
    return owner + ':' + id;
  }

  async function market(asset, liveBook) {
    const symbol = asset + 'RUSDPERP';
    const [listing, book] = await Promise.all([
      get('perpMarketDefinitions'),
      (async () => {
        const live = await liveBook?.();
        if (live) return live;
        const snapshot = await get('market/' + symbol + '/depth');
        if (snapshot.symbol !== symbol || snapshot.type !== 'SNAPSHOT') throw new Error('Reya order book is unavailable.');
        const levels = rows => positiveLevels(rows.map(row => [row.px, row.qty]));
        return { time: Number(snapshot.updatedAt), bids: levels(snapshot.bids), asks: levels(snapshot.asks) };
      })(),
    ]);
    const row = listing.find(item => item.symbol === symbol && item.status === 'TRADING');
    if (!row || !Number.isSafeInteger(row.marketId)) throw new Error('Reya market is unavailable.');
    const tick = dec(row.tickSize);
    return {
      symbol, marketId: row.marketId, ...book, step: dec(row.qtyStepSize), minimum: dec(row.minOrderQty),
      priceLimit: (cap, side) => side === 'buy' ? onStep(cap, tick) : cap.div(tick).ceil().mul(tick),
    };
  }

  async function accountState(connection, market) {
    const owner = ownerAddress(connection);
    const id = accountNumber(connection);
    const [summaries, positions, orders] = await Promise.all([
      wallet(owner, 'accountSummaries', { accountId: id }),
      wallet(owner, 'positions'),
      wallet(owner, 'openOrders'),
    ]);
    const summary = summaries.find(row => row.accountId === id);
    if (summary?.freeCollateral == null || !Array.isArray(positions) || !Array.isArray(orders)) throw new Error('Reya account state is unavailable.');
    const rows = positions.filter(row => row.accountId === id && row.symbol === market.symbol && row.exchangeId === exchangeId);
    if (rows.length > 1 || rows.some(row => !['A', 'B'].includes(row.side))) throw new Error('Reya position data is unavailable.');
    const row = rows[0];
    return {
      size: row ? dec(row.qty).abs().mul(row.side === 'B' ? 1 : -1).toFixed() : '0',
      available: summary.freeCollateral, openOrders: orders.some(order => order.accountId === id), takerFee: null,
    };
  }

  async function submit(connection, leg, reduceOnly, id) {
    const clientId = BigInt('0x' + id.slice(0, 16));
    const clock = BigInt(Date.now()) * 1000n;
    const signer = privateKeyToAccount(connection.agentKey).address;
    const previous = nonces.get(signer) ?? 0n;
    const nonce = clock > previous ? clock : previous + 1n;
    if (nonces.size >= 2_000) {
      for (const [key, value] of nonces) if (clock - value > 600_000_000n) nonces.delete(key);
      if (nonces.size >= 2_000) throw new Error('Reya signer is busy.');
    }
    nonces.set(signer, nonce);
    const order = await signReyaOrder(connection, leg, reduceOnly, clientId, nonce, Math.floor(Date.now() / 1000) + 30);
    const outcome = await requestJson(host, '/v2/createOrder', {}, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(order),
    });
    if (outcome.clientOrderId !== order.clientOrderId || typeof outcome.orderId !== 'string'
        || !['FILLED', 'CANCELLED'].includes(outcome.status)) throw new Error('Reya IOC fill needs reconciliation.');
    const size = amount(outcome.cumQty ?? (outcome.status === 'CANCELLED' && outcome.fillCount === 0 ? '0' : undefined));
    if (!Number.isFinite(size) || size < 0 || dec(size).gt(leg.quantity)) throw new Error('Reya IOC fill needs reconciliation.');
    return { size: dec(outcome.cumQty ?? 0).toFixed(), id: outcome.orderId };
  }

  return { validate, market, accountState, submit };
}
