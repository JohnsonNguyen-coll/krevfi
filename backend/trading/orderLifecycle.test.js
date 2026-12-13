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
