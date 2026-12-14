import { sessionSigner } from './sessionSigner.js';
import { ConnectionError } from './connectionErrors.js';
import { encode } from '@msgpack/msgpack';
import { keccak256, hexToSignature, zeroAddress } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { setTimeout as delay } from 'node:timers/promises';
import { requestJson } from '../fundingSources.js';
import { dec, onStep, positiveLevels } from './book.js';

const headers = { 'Content-Type': 'application/json', 'x-api-version': '2026-08-16' };
const types = { Agent: [
  { name: 'txflowNetwork', type: 'string' }, { name: 'chainId', type: 'uint32' },
  { name: 'apiVersion', type: 'uint32' }, { name: 'connectionId', type: 'bytes32' },
] };

export async function signTxFlowOrder(agentKey, network, action, nonce) {
  const { type, ...body } = action;
  if (!['order', 'cancelByCloid'].includes(type)) throw new Error('TxFlow signer only accepts order and cancel actions.');
  const suffix = Buffer.alloc(9);
  suffix.writeBigUInt64BE(BigInt(nonce));
  const connectionId = keccak256(Buffer.concat([encode(body), suffix]));
  const txflowNetwork = network === 'mainnet' ? 'TxFlow-Mainnet' : 'TxFlow-Testnet';
  const chainId = network === 'mainnet' ? 869 : 2511;
  const signer = privateKeyToAccount(agentKey);
  const hex = await signer.signTypedData({
    domain: { name: txflowNetwork, version: '1', chainId, verifyingContract: zeroAddress },
    primaryType: 'Agent', types, message: { txflowNetwork, chainId, apiVersion: 1, connectionId },
  });
  const { r, s, yParity } = hexToSignature(hex);
  return { action, signature: { r, s, v: 27 + yParity }, nonce, vaultAddress: null, signatureChainId: null };
}

export function txFlowAdapter(network, read = requestJson) {
  const host = network === 'mainnet' ? 'https://rpc.txflow.com' : 'https://rpc.txflow-testnet.xyz';
  const post = (path, body) => read(host, path, {}, { method: 'POST', headers, body: JSON.stringify(body) });
  async function info(type, params = {}) {
    const payload = await post('/info', { type, ...params });
    if (type === 'agentOwner' && (payload?.success !== true || payload.code !== 0 || !payload.data))
      throw new ConnectionError('TxFlow could not confirm the agent owner. Retry verification.', 'txflow_response', 502);
    if (!payload?.success || payload.code !== 0 || payload.data == null) throw new Error('TxFlow account or market data is unavailable.');
    return payload.data;
  }

  async function validate({ account, agentKey }) {
    if (!/^0x[a-f0-9]{40}$/i.test(account) || !/^0x[a-f0-9]{64}$/i.test(agentKey)) throw new ConnectionError('Enter a TxFlow account and agent key.');
    const agent = sessionSigner(agentKey, 'TxFlow').address.toLowerCase();
    if (agent === account.toLowerCase()) throw new ConnectionError('Use a separate TxFlow agent key.');
    const owner = await info('agentOwner', { agent });
    if (owner.agent?.toLowerCase() !== agent)
      throw new ConnectionError('TxFlow returned a different agent. Retry verification.', 'txflow_agent', 502);
    if (!owner.user) throw new ConnectionError('Authorize the agent in TxFlow first.', 'txflow_unregistered');
    if (owner.user.toLowerCase() !== account.toLowerCase())
      throw new ConnectionError('This TxFlow agent belongs to a different account.', 'txflow_owner');
    return account.toLowerCase();
  }

  async function market(asset, liveBook) {
    const [listing, live] = await Promise.all([info('perpMeta'), liveBook?.()]);
    const { universe } = listing;
    const symbol = asset + '-USDC';
    const row = universe.find(item => item.name === symbol && item.baseCurrency === asset && item.quoteCurrency === 'USDC' &&
      !item.delisted && !item.haltTrading && !item.onlyIsolated);
    if (!row || !Number.isSafeInteger(row.index)) throw new Error('TxFlow market is unavailable for cross-margin pairing.');
    let book = live;
    if (!book) {
      const snapshot = await info('l2Book', { coin: String(row.index) });
      if (snapshot.coin !== symbol) throw new Error('TxFlow order book did not match the market.');
      const [bids, asks] = snapshot.levels.map(levels => positiveLevels(levels.map(level => [level.px, level.sz])));
      book = { time: snapshot.time, bids, asks };
    }
    const tick = dec(row.priceTick);
    const step = dec(row.basePrecision);
    return {
      symbol, marketId: row.index, step, minimum: step, maximum: row.maxLimitOrderSize,
      ...book,
      priceLimit: (cap, side) => side === 'buy' ? onStep(cap, tick) : cap.div(tick).ceil().times(tick),
    };
  }

  async function accountState(connection, market, inspect = false) {
    const user = connection.account;
    const states = await Promise.all([info('clearinghouseState', { user, accountType: 'perp' }), info('frontendOpenOrders', { user })]);
    const [account, orders] = states;
    if (!Array.isArray(account.assetPositions) || !Array.isArray(orders) || account.withdrawable == null) throw new Error('TxFlow account state is unavailable.');
    const positions = account.assetPositions.map(row => row.position)
      .filter(row => String(row.coin) === String(market.marketId) || String(row.asset) === String(market.marketId) || row.coin === market.symbol);
    if (positions.length > 1 || positions.some(row => row.leverage?.type !== 'cross')) throw new Error('TxFlow pairing requires a single cross-margin position.');
    const working = orders.map(row => row.order ?? row).filter(order => {
      const identity = order.instrumentId ?? order.asset ?? order.symbol ?? order.coin;
      return identity == null || String(identity) === String(market.marketId) || identity === market.symbol || identity === market.symbol.replace(/-USDC$/, '');
    });
    return { size: positions[0]?.szi ?? '0', available: account.withdrawable, openOrders: working.length > 0,
      takerFee: null, ...(inspect && { working }) };
  }

  async function submit(connection, leg, reduceOnly, id) {
    const nonce = Date.now();
    const action = {
      type: 'order', grouping: 'na', orders: [{
        a: leg.marketId, b: leg.side === 'buy', p: leg.limit, s: leg.quantity, r: reduceOnly,
        t: { limit: { tif: 'Ioc' } }, c: id, m: 'cross',
      }],
    };
    const result = await post('/exchange', await signTxFlowOrder(connection.agentKey, network, action, nonce));
    if (result?.status !== 'ok' || result.code !== 0 || result.data?.type !== 'PlaceOrder') {
      throw new Error('TxFlow order acceptance could not be confirmed.');
    }
    for (let attempt = 0; attempt < 4; attempt++) {
      const history = await info('historicalOrders', { user: connection.account, accountType: ['perp'],
        coin: String(leg.marketId), startTimeMs: nonce - 5000, limit: 30 }).catch(() => undefined);
      const row = history?.data?.find(item => item.order?.cloid === id);
      if (row && ['filled', 'canceled', 'cancelled', 'rejected'].includes(row.status) && /^\d+(?:\.\d+)?$/.test(row.order.filledAmount)) {
        const size = dec(row.order.filledAmount);
        if (size.lte(leg.quantity)) return {
          id: String(row.order.oid), size: size.toFixed(), price: row.order.avgFillPrice, rejected: row.status === 'rejected',
        };
      }
      await delay(600);
    }
    throw new Error('TxFlow accepted the request. Confirm its final order status on the venue.');
  }

  async function sendAction(c, action) {
    const reply = await post('/exchange', await signTxFlowOrder(c.agentKey, network, action, Date.now()));
    if (reply?.status !== 'ok' || reply.code !== 0 || (action.type === 'order' && reply.data?.type !== 'PlaceOrder')) throw new Error('Unconfirmed TxFlow request.');
  }
  const postQuote = (c, q) => sendAction(c, {
    type: 'order', grouping: 'na', orders: [{ a: q.marketId, b: q.side === 'buy', p: q.price, s: q.quantity,
      r: false, t: { limit: { tif: 'Alo' } }, c: q.id, m: 'cross' }],
  });
  const cancelQuote = (c, q) => sendAction(c, { type: 'cancelByCloid', cancels: [{ asset: q.marketId, cloid: q.id }] });
  async function settledQuote(c, q) {
    const history = await info('historicalOrders', { user: c.account, accountType: ['perp'],
      coin: String(q.marketId), startTimeMs: q.sentAt - 5000, limit: 100 });
    const row = history.data.find(item => item.order?.cloid === q.id);
    if (['filled', 'canceled', 'cancelled', 'rejected'].includes(row?.status)) return row.order.filledAmount;
  }

  return { validate, market, accountState, submit, makerState: accountState, postQuote, cancelQuote, settledQuote };
}
