import { lighterAdapter } from './lighter.js';
import { ondoAdapter } from './ondo.js';
import { reyaAdapter } from './reya.js';
import { arcusAdapter } from './arcus.js';
import { txFlowAdapter } from './txflow.js';
import { bulletAdapter } from './bullet.js';
import { riseAdapter } from './risex.js';
import { decibelFill } from './decibel.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { generatePrivateKey } from 'viem/accounts';
import { tradeXyzAdapter } from './tradexyz.js';

const id = 'ab'.repeat(16);
const account = '0x' + '01'.repeat(20);
const leg = { marketId: 100001, symbol: 'xyz:NVDA', side: 'sell', quantity: '1', limit: '100' };

test('TradeXYZ SDK distinguishes an explicit IOC rejection from a lost response', async t => {
  const c = { agentKey: generatePrivateKey(), account };
  const api = tradeXyzAdapter('testnet');
  const orders = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const request = JSON.parse(options.body);
    orders.push(request.action.orders[0]);
    if (orders.length === 3) throw new Error('offline');
    const status = orders.length === 1 ? { error: 'No liquidity' } : { filled: { totalSz: '0.5', avgPx: '101', oid: 42 } };
    return Response.json({ status: 'ok', response: { type: 'order', data: { statuses: [status] } } });
  });
  assert.equal((await api.submit(c, leg, false, id)).rejected, true);
  assert.equal((await api.submit(c, leg, true, id)).size, '0.5');
  await assert.rejects(api.submit(c, leg, true, id));
  assert.deepEqual(orders.map(o => o.r), [false, true, true]);
  assert.ok(orders.every(o => o.c === '0x' + id && o.t.limit.tif === 'Ioc'));
});

const q = { ...leg, id, price: leg.limit, sentAt: Date.now() };
const seed = '11'.repeat(32);
const connection = { account, agentKey: generatePrivateKey(), ownerWallet: account, accountId: '7', accountIndex: '0', address: account, seed };
const market = { step: '0.01', tick: '0.01' };

test('Decibel reads a terminal event even when placement comes first', () => {
  const order = { id, quantity: '1', marketId: '0x' + '0'.repeat(63) + '1' };
  const event = { client_order_id: id, market: '0x1', orig_size: '1', order_id: '42' };
  const items = [{ ...event, status: 'Open' }, { ...event, market: '0x2', status: 'Filled' },
    { ...event, status: 'Cancelled', size_delta: '0.7' }];
  assert.equal(decibelFill({ items }, order).size, '0.3');
  items[2].size_delta = '2';
  assert.equal(decibelFill({ items }, order), undefined);
});

test('Lighter checks active orders without a position and reconciles signed IOC by client index', async t => {
  const c = { accountIndex: '1', keyIndex: '4', apiPrivateKey: seed };
  const row = { market_index: 1, owner_account_index: 1, order_index: 23,
    client_order_index: Number.parseInt(id.slice(0, 12), 16), time_in_force: 'immediate-or-cancel',
    filled_base_amount: '0.2', status: 'canceled' };
  const actions = [];
  const api = lighterAdapter('testnet', {}, '.', async (_, data) => {
    actions.push(data);
    return { token: 'test', txInfo: 'test', txType: 1 };
  });
  t.mock.method(globalThis, 'fetch', async url => {
    const results = { account: { accounts: [{ index: 1, positions: [] }] }, accountActiveOrders: { orders: [row] },
      accountInactiveOrders: { orders: [row] }, nextNonce: { nonce: 5 }, sendTx: { tx_hash: 'test' } };
    return Response.json({ code: 200, ...results[url.pathname.split('/').at(-1)] });
  });
  const contract = { ...q, marketId: 1 };
  assert.equal((await api.accountState(c, contract)).openOrders, true);
  const result = await api.submit(c, contract, true, id, { pricePlaces: 2, sizePlaces: 3 });
  assert.equal(result.size, '0.2');
  assert.equal(actions.at(-1).order.reduceOnly, true);
  assert.equal(actions.at(-1).order.baseAmount, 1000);
  await api.cancelQuote(c, contract);
  assert.equal(actions.at(-1).order.index, 23);
});

test('Ondo consumes the terminal placement response without an extra lookup', async t => {
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async (_, options) => {
    calls++;
    return Response.json({ success: true, result: { ...JSON.parse(options.body), status: 'fullyfilled', filledSize: '1', orderId: '1' } });
  });
  assert.equal((await ondoAdapter().submit({ keyId: 'test', apiSecret: seed }, leg, true, id)).size, '1');
  assert.equal(calls, 1);
});

test('Reya correlates cancel and partial execution to the original account and order', async t => {
  const api = reyaAdapter();
  const requests = [];
  const clientOrderId = BigInt('0x' + id.slice(0, 16)).toString();
  const row = { clientOrderId, accountId: 7, symbol: q.symbol, orderId: '12', status: 'CANCELLED', cumQty: '0.4' };
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (options.body) requests.push(JSON.parse(options.body));
    return Response.json(url.pathname.endsWith('/orderHistory') ? { data: [{ ...row, orderId: '13', cumQty: '1' }, row] } :
      { ...row, status: requests.at(-1).postOnly ? 'OPEN' : 'CANCELLED' });
  });
  assert.equal((await api.submit(connection, leg, true, id)).size, '0.4');
  const receipt = await api.postQuote(connection, q);
  await api.cancelQuote(connection, q);
  assert.equal(await api.settledQuote(connection, { ...q, receipt }), '0.4');
  assert.equal(requests[0].reduceOnly, true);
  assert.equal(requests[1].postOnly, true);
  assert.equal(requests[2].clientOrderId, clientOrderId);
  assert.equal(new Set(requests.map(r => r.nonce)).size, 3);
});

test('Arcus reads IOC and maker fills by receipt and cancels only the intended quote', async () => {
  const requests = [];
  const api = arcusAdapter('testnet', async (_, path, params, options) => {
    if (options?.body) requests.push(JSON.parse(options.body));
    return { orderId: 'ticket', clientId: id, status: 'CANCELED', filledSize: '0.3' };
  });
  assert.equal((await api.submit(connection, leg, true, id, market)).size, '0.3');
  const receipt = await api.postQuote(connection, q, market);
  await api.cancelQuote(connection, q);
  assert.equal(await api.settledQuote(connection, { ...q, receipt }), '0.3');
  assert.equal(await api.settledQuote(connection, { ...q, receipt: 'other' }), undefined);
  assert.deepEqual(requests.map(r => r.timeInForce ?? r.kind), ['IOC', 'ALO', 'clientId']);
  assert.equal(requests[2].clientId, id);
});

test('TxFlow submits reduce-only IOC, posts Alo and signs targeted cancellation', async () => {
  const actions = [];
  const api = txFlowAdapter('testnet', async (_, path, params, options) => {
    const body = JSON.parse(options.body);
    if (path === '/info') return { success: true, code: 0, data: { data: [{ status: 'canceled', order: { cloid: id, filledAmount: '0.1', oid: 7 } }] } };
    actions.push(body.action);
    return { status: 'ok', code: 0, data: { type: 'PlaceOrder' } };
  });
  assert.equal((await api.submit(connection, leg, true, id)).size, '0.1');
  await api.postQuote(connection, q);
  await api.cancelQuote(connection, q);
  assert.equal(await api.settledQuote(connection, q), '0.1');
  assert.equal(actions[0].orders[0].r, true);
  assert.equal(actions[1].orders[0].t.limit.tif, 'Alo');
  assert.deepEqual(actions[2].cancels, [{ asset: q.marketId, cloid: id }]);
});

test('Bullet correlates IOC and maker reports by signed transaction hash', async t => {
  const api = bulletAdapter();
  const chainHash = '77'.repeat(32);
  const contract = { ...q, marketId: 21001, chainHash };
  const c = { delegateSeed: seed, ownerAddress: 'test' };
  let sent = 0;
  t.mock.method(globalThis, 'fetch', async url => {
    if (url.pathname === '/tx/submit') return Response.json({ id: String(++sent) });
    return Response.json({ data: ['1','2'].map(hash => ({ symbol: q.symbol, side: 'SELL', origQty: '1',
      txHashes: [hash], id: hash, status: 'CANCELED', executedQty: '0.' + hash })) });
  });
  assert.equal((await api.submit(c, contract, true, id, { chainHash })).size, '0.1');
  const receipt = await api.postQuote(c, contract);
  await api.cancelQuote(c, contract);
  assert.equal(await api.settledQuote(c, { ...contract, receipt }), '0.2');
  assert.equal(sent, 3);
});

test('RISEx converts IOC units and cancels matching resting orders only', async () => {
  const requests = [];
  const row = { order_id: '7', resting_order_id: '11', client_order_id: BigInt('0x' + id.slice(0, 16)).toString(),
    status: 'ORDER_STATUS_CANCELLED', filled_size: '0.2' };
  const api = riseAdapter('mainnet', async (_, path, params, options) => {
    if (options?.body) requests.push(JSON.parse(options.body));
    const data = {
      '/v1/auth/eip712-domain': { chain_id: 4153, name: 'RISEx', version: '1', verifying_contract: account },
      '/v1/system/config': { chain: { chain_id: 4153 }, addresses: { router: account, auth: account } },
      ['/v1/nonce-state/' + account]: { nonce_anchor: '1', current_bitmap_index: requests.length },
      '/v1/orders/place': { order_id: '7', filled_quantity: '200000000000000000' },
      '/v1/orders/open': { orders: [row] }, '/v1/orders/cancel': {}, '/v1/orders': { orders: [row] },
    };
    return { data: data[path] };
  });
  const contract = { ...q, marketId: 36 };
  assert.equal((await api.submit(connection, contract, true, id, market)).size, '0.2');
  const receipt = await api.postQuote(connection, contract, market);
  await api.cancelQuote(connection, { ...contract, receipt: '8' });
  assert.equal(requests.length, 2);
  await api.cancelQuote(connection, { ...contract, receipt });
  assert.equal(requests[2].order_id, '7');
  assert.equal(await api.settledQuote(connection, { ...contract, receipt }), '0.2');
});
