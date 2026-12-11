import assert from 'node:assert/strict';
import { createPublicKey, verify } from 'node:crypto';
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
