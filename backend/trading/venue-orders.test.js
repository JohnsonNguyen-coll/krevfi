import assert from 'node:assert/strict';
import { createHmac, createPublicKey, verify } from 'node:crypto';
import { decibelAdapter, decibelOrderArguments } from './decibel.js';
import { signBulletOrder } from './bullet.js';
import { ondoAdapter } from './ondo.js';
import { signReyaOrder } from './reya.js';
import test from 'node:test';
import { privateKeyToAccount } from 'viem/accounts';
import { arcusLimitOrder } from './arcus.js';
import { riseLimitOrder } from './risex.js';
import { signTxFlowOrder } from './txflow.js';

const address = '0x0000000000000000000000000000000000000001';
const seed = '11'.repeat(32);
const id = 'ac'.repeat(16);
const time = 1_796_965_000_000;

test('Arcus signs exact integer ticks, timestamp, reduce-only flag, and IOC', () => {
  const result = arcusLimitOrder({ address, accountIndex: '0', seed },
    { marketId: 28, side: 'sell', quantity: '0.3', limit: '125.21' }, { step: '0.001', tick: '0.01' }, true, id, time);
  const body = JSON.parse(result.body);
  assert.equal(body.timeInForce, 'IOC');
  assert.equal(body.reduceOnly, true);
  assert.equal(body.timestamp, '1796965000000000000');
  const canonical = '{"ad":"' + address + '","ai":0,"c":"' + id + '","ct":1796965000000000000,"g":1800421000000000000,"m":28,"op":1,"p":12521,"q":300,"r":1,"s":1,"t":2,"v":1}';
  const publicKey = createPublicKey({
    key: Buffer.from('302a300506032b6570032100' + result.headers['X-API-Key'], 'hex'), format: 'der', type: 'spki',
  });
  assert.equal(verify(null, Buffer.from(canonical), publicKey, Buffer.from(result.headers['X-Signature'], 'hex')), true);
});

test('RISEx uses a registered session signer and advances a full nonce bitmap', async () => {
  const connection = { account: address, agentKey: '0x' + seed };
  const actual = await riseLimitOrder(connection, { marketId: 36, side: 'buy', quantity: '0.12', limit: '125.21' },
    { step: '0.001', tick: '0.01' }, true, id, {
      domain: { name: 'RISEx', version: '1', chainId: 4153, verifyingContract: '0x0000000000000000000000000000000000000003' },
      nonce: { nonce_anchor: '9', current_bitmap_index: 208 }, router: '0x0000000000000000000000000000000000000002',
    }, time);
  assert.equal(actual.time_in_force, 3);
  assert.equal(actual.reduce_only, true);
  assert.equal(actual.size_steps, 120);
  assert.equal(actual.price_ticks, 12521);
  assert.equal(actual.permit.nonce_anchor, '10');
  assert.equal(actual.permit.nonce_bitmap_index, 0);
  assert.equal(actual.permit.signer, privateKeyToAccount(connection.agentKey).address);
  assert.equal(Buffer.from(actual.permit.signature, 'base64').length, 65);
});


test('TxFlow matches the published MessagePack and EIP-712 order signature vector', async () => {
  const action = { type: 'order', grouping: 'na', orders: [{ a: 1, b: true, p: '50000.0',
    s: '0.01', r: false, t: { limit: { tif: 'Gtc' } } }] };
  const signed = await signTxFlowOrder('0x' + 'ab'.repeat(32), 'testnet', action, 1700000000000);
  assert.deepEqual(signed.signature, {
    r: '0x4064848dd881985c52dacdc00f7046f1010f7f370e34620d36fcf3b2d1ecb3e0',
    s: '0x25c45ad67b9506ac653fc3658f47aa8b6002bfa86a31ae619b334d71aa8b4f6f', v: 27,
  });
});

test('Decibel encodes the IOC reduce-only order with integer chain units', () => {
  const subaccount = '0x11';
  const marketId = '0x22';
  const id = '00000000000000000000000000000001';
  const args = decibelOrderArguments(subaccount, {
    marketId, limit: '123.45', quantity: '3.125', side: 'sell',
  }, { pricePlaces: 6, sizePlaces: 3 }, true, id);
  assert.deepEqual(args, [subaccount, marketId, 123450000n, 3125n, false, 2, true, id,
    null, null, null, null, null, null, null]);
});

test('Ondo verifies trade-only scopes and signs IOC and lookup requests', async t => {
  const connection = { keyId: 'ondoKeyId_example', apiSecret: 'ondoApiSecret_example1' };
  const sent = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const { headers, method, body } = options;
    const expected = createHmac('sha256', connection.apiSecret)
      .update(headers['ONDO-TIMESTAMP'] + method + url.pathname + url.search + (body ?? ''))
      .digest('hex');
    assert.equal(headers['ONDO-KEY-ID'], connection.keyId);
    assert.equal(headers['ONDO-SIGN'], expected);
    let result;
    switch (url.pathname) {
      case '/v1/account':
        result = { accountID: '123', accountState: 'open' };
        break;
      case '/v1/api_keys':
        result = [{ keyId: connection.keyId, scopes: ['trade'] }];
        break;
      case '/v1/perps/orders':
        sent.push(JSON.parse(body));
        result = { orderId: 'order-123' };
        break;
      case '/v1/perps/orders/client:test-id':
        result = { clientOrderId: 'test-id', orderId: 'order-123', market: 'NVDA-USD.P', filledSize: '0.25', status: 'canceled' };
        break;
      default:
        assert.fail('Unexpected Ondo path ' + url.pathname);
    }
    return Response.json({ success: true, result });
  });
  const adapter = ondoAdapter();
  assert.equal(await adapter.validate(connection), '123');
  const result = await adapter.submit(connection, { side: 'sell', symbol: 'NVDA-USD.P', limit: '125', quantity: '1' }, true, 'test-id');
  assert.deepEqual(sent, [{
    side: 'sell', price: '125', size: '1', market: 'NVDA-USD.P', clientOrderId: 'test-id',
    type: 'limit', timeInForce: 'IOC', reduceOnly: true,
  }]);
  assert.deepEqual(result, { size: '0.25', id: 'order-123' });
});

test('Reya uses a generated wallet signature with IOC and the specified client ID', async () => {
  const key = '0x' + '11'.repeat(32);
  const leg = { marketId: 82, symbol: 'NVDARUSDPERP', side: 'sell', quantity: '0.25', limit: '123.45' };
  const result = await signReyaOrder({ agentKey: key, accountId: '100' }, leg, true, 123n, 456n, 1_796_970_000);
  assert.equal(result.timeInForce, 'IOC');
  assert.equal(result.reduceOnly, true);
  assert.equal(result.clientOrderId, '123');
  assert.equal(result.nonce, '456');
  assert.equal(result.isBuy, false);
  assert.match(result.signature, /^0x[0-9a-f]{130}$/i);
});

test('Bullet signs only the documented Borsh IOC call and includes the chain hash', () => {
  const chain = Buffer.alloc(32, 0x77);
  const body = signBulletOrder('11'.repeat(32), chain.toString('hex'), {
    marketId: 21001, side: 'sell', limit: '124.45', quantity: '1.25',
  }, true, 123n, 1_796_970_000_000);
  const envelope = Buffer.from(body, 'base64');
  const key = createPublicKey({
    key: Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), envelope.subarray(65, 97)]),
    format: 'der', type: 'spki',
  });
  const call = envelope.subarray(97);
  assert.deepEqual([...call.subarray(0, 3)], [7, 0, 20]);
  assert.equal(call.readUInt16LE(3), 21001);
  assert.equal(call.readUInt32LE(5), 1);
  assert.deepEqual([...call.subarray(41, 45)], [1, 3, 1, 1]);
  assert.equal(call.readBigUInt64LE(45), 123n);
  assert.ok(verify(null, Buffer.concat([envelope.subarray(0, 1), call, chain]), key, envelope.subarray(1, 65)));
});

test('Decibel requests server-authenticated market data and derives integer steps', async t => {
  const market = '0x' + '1'.repeat(64);
  const now = Date.now();
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(options.headers.Authorization, 'Bearer test-node-key');
    if (url.pathname.endsWith('/markets')) return Response.json([{
      asset_type: 'perp', market_name: 'NVDA/USD', market_addr: market,
      mode: 'Open', px_decimals: 6, sz_decimals: 3, tick_size: 10_000, lot_size: 5, min_size: 10,
    }]);
    assert.equal(url.searchParams.get('market'), market);
    return Response.json({ bids: [['124.40', '10']], asks: [['124.41', '10']], timestamp: now });
  });
  const book = await decibelAdapter('test-node-key').market('NVDA');
  assert.equal(book.step.toFixed(), '0.005');
  assert.equal(book.minimum.toFixed(), '0.01');
  assert.equal(book.priceLimit(book.asks[0][0].plus('0.009'), 'buy').toFixed(), '124.41');
});

test('maker signing uses venue-specific passive flags and targeted cancellation', async () => {
  const leg = { postOnly: true, marketId: 12, symbol: 'BTCRUSDPERP', side: 'buy', limit: '100', quantity: '1' };
  const market = { tick: '0.1', step: '0.01', pricePlaces: 2, sizePlaces: 2 };
  const c = { accountId: '2', account: address, agentKey: '0x' + seed, seed, address, accountIndex: '0' };
  assert.equal(JSON.parse(arcusLimitOrder(c, leg, market, false, id, time).body).timeInForce, 'ALO');
  assert.equal(decibelOrderArguments(address, leg, market, false, id)[5], 1);
  const reya = await signReyaOrder(c, leg, false, 42n, 62n, 1800000000, true);
  assert.equal(reya.timeInForce, 'GTC');
  assert.equal(reya.postOnly, true);
  const rise = await riseLimitOrder(c, leg, market, false, id, {
    domain: { name: 'RISEx', version: '1', chainId: 4153, verifyingContract: address },
    nonce: { nonce_anchor: '10', current_bitmap_index: 0 }, router: address,
  }, time);
  assert.equal(rise.post_only, true);
  assert.equal(rise.time_in_force, 0);
  const bullet = l => Buffer.from(signBulletOrder(seed, seed, l, false, 42n, time), 'base64').subarray(97);
  assert.equal(bullet(leg)[42], 1);
  const cancel = bullet({ ...leg, cancelClient: true });
  assert.equal(cancel[2], 22);
  assert.equal(cancel.readBigUInt64LE(11), 42n);
  await assert.rejects(signTxFlowOrder(c.agentKey, 'testnet', { type: 'withdraw' }, time));
});
