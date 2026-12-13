import assert from 'node:assert/strict';
import test from 'node:test';
import { tradingStore } from './store.js';
import { verifyAndSave } from './connectionErrors.js';
import { generateKeyPairSync, randomBytes } from 'node:crypto';
import bs58 from 'bs58';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { tradeXyzAdapter } from './tradexyz.js';
import { riseAdapter } from './risex.js';
import { txFlowAdapter } from './txflow.js';
import { arcusAdapter } from './arcus.js';
import { bulletAdapter } from './bullet.js';
import { lighterAdapter } from './lighter.js';
import { ondoAdapter } from './ondo.js';

const account = '0x' + randomBytes(20).toString('hex');
const agentKey = generatePrivateKey();
const signer = privateKeyToAccount(agentKey).address;
const credentials = { account, agentKey };
const { publicKey, privateKey } = generateKeyPairSync('ed25519');
const seed = privateKey.export({ format: 'der', type: 'pkcs8' }).subarray(-32).toString('hex');
const pub = publicKey.export({ format: 'der', type: 'spki' }).subarray(-32);

test('TradeXYZ recognizes non-expiring named wallets but rejects expired or incomplete entries', async t => {
  const row = { address: signer, validUntil: null };
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url.hostname, 'api.hyperliquid.xyz');
    assert.deepEqual(JSON.parse(options.body), { type: 'extraAgents', user: account });
    return Response.json([row]);
  });
  const verify = () => tradeXyzAdapter('mainnet').validate(credentials);
  assert.equal(await verify(), account);
  row.validUntil = Date.now() + 30000;
  assert.equal(await verify(), account);
  for (row.validUntil of [0, Date.now() - 1, undefined, 'bad'])
    await assert.rejects(verify(), { code: 'xyz_expiry' });
  row.address = account;
  await assert.rejects(verify(), { code: 'xyz_agent' });
});

test('TxFlow checks versioned response, agent identity and owner', async () => {
  const data = { agent: signer, user: account };
  const adapter = txFlowAdapter('mainnet', async (_, path, params, options) => {
    assert.equal(path, '/info');
    assert.equal(options.headers['x-api-version'], '2026-08-16');
    assert.deepEqual(JSON.parse(options.body), { type: 'agentOwner', agent: signer.toLowerCase() });
    return { success: true, code: 0, data };
  });
  const verify = () => adapter.validate(credentials);
  assert.equal(await verify(), account);
  data.user = null;
  await assert.rejects(verify(), { code: 'txflow_unregistered' });
  data.user = signer;
  await assert.rejects(verify(), { code: 'txflow_owner' });
  data.agent = account;
  await assert.rejects(verify(), { code: 'txflow_agent' });
});

test('RISEx rejects missing, revoked and expired signers', async () => {
  const data = { status: 1, status_description: 'Active' };
  const adapter = riseAdapter('mainnet', async (_, path, params) => {
    assert.equal(path, '/v1/auth/session-key-status');
    assert.deepEqual(params, { account, signer });
    return { data };
  });
  const verify = () => adapter.validate(credentials);
  assert.equal(await verify(), account);
  data.expiration = '1';
  await assert.rejects(verify(), { code: 'rise_expired' });
  data.status_description = 'Revoked';
  await assert.rejects(verify(), { code: 'rise_session' });
  data.status = 0;
  data.status_description = 'NotExist';
  await assert.rejects(verify(), { code: 'rise_session' });
});

test('Invalid EVM trading keys produce safe, actionable errors before any request', async () => {
  for (const adapter of [riseAdapter, txFlowAdapter, tradeXyzAdapter])
    await assert.rejects(adapter('mainnet').validate({ account, agentKey: '0x' + '00'.repeat(32) }),
      { code: 'invalid_trading_key' });
});

test('Arcus scopes matching keys to the selected subaccount and rejects withdrawal permissions', async () => {
  const row = { address: account, apiKey: pub.toString('hex'), status: 'ACTIVE', accountIndex: 1, validUntil: 0 };
  const keys = [row];
  const adapter = arcusAdapter('mainnet', async (_, path) => path === '/v1/apiKeys'
    ? { apiKeys: keys } : { freeCollateral: 0, positions: [] });
  const verify = () => adapter.validate({ address: account, seed, accountIndex: '0' });
  await assert.rejects(verify(), { code: 'arcus_scope' });
  keys.push({ ...row, accountIndex: 0 });
  assert.equal(await verify(), account + ':0');
  keys.pop();
  row.allSubaccounts = true;
  delete row.accountIndex;
  assert.equal(await verify(), account + ':0');
  row.permissions = ['withdraw'];
  await assert.rejects(verify(), { code: 'arcus_permissions' });
  row.permissions = [];
  row.validUntil = 1;
  await assert.rejects(verify(), { code: 'arcus_expiry' });
  row.address = signer;
  await assert.rejects(verify(), { code: 'arcus_key' });
});

test('Bullet distinguishes an invalid delegate from a missing main account', async t => {
  const ownerAddress = bs58.encode(randomBytes(32));
  const grant = { parent: ownerAddress, expiresAt: null };
  let status = 200;
  t.mock.method(globalThis, 'fetch', async url => {
    if (url.pathname === '/api/v1/delegateOf') {
      assert.equal(url.searchParams.get('address'), bs58.encode(pub));
      return Response.json(grant, { status: status === 400 ? 400 : 200 });
    }
    assert.equal(url.searchParams.get('address'), ownerAddress);
    return Response.json({ availableBalance: 0 }, { status: status === 404 ? 404 : 200 });
  });
  const verify = () => bulletAdapter().validate({ ownerAddress, delegateSeed: seed });
  assert.equal(await verify(), ownerAddress);
  status = 400;
  await assert.rejects(verify(), { code: 'bullet_delegate' });
  status = 404;
  await assert.rejects(verify(), { code: 'bullet_account' });
  status = 200;
  grant.expiresAt = 1;
  await assert.rejects(verify(), { code: 'bullet_expired' });
  grant.parent = bs58.encode(pub);
  await assert.rejects(verify(), { code: 'bullet_owner' });
});

test('Lighter checks both SDK result and account identity, including HTTP 400 for missing index', async t => {
  let missing = false;
  t.mock.method(globalThis, 'fetch', async url => {
    assert.equal(url.searchParams.get('value'), '42');
    return missing ? Response.json({ code: 21100 }, { status: 400 }) :
      Response.json({ code: 200, accounts: [{ account_index: 42, positions: [] }] });
  });
  const adapter = lighterAdapter('mainnet', {}, '.', async (_, data) => {
    assert.equal(data.action, 'validate');
    assert.equal(data.keyIndex, 4);
    if (missing) throw new Error('signer failure');
    return { token: 'fixture' };
  });
  const verify = () => adapter.validate({ accountIndex: '42', keyIndex: '4', apiPrivateKey: seed });
  assert.equal(await verify(), '42');
  missing = true;
  await assert.rejects(verify(), { code: 'lighter_account' });
});

test('Ondo maps API errors without exposing upstream text and rejects Transfer permission', async t => {
  const keyId = 'ondoKeyId_example';
  const apiSecret = 'ondoApiSecret_example_fixture';
  let code;
  t.mock.method(globalThis, 'fetch', async url => {
    if (code) return Response.json({ error_code: code, error: 'private upstream details' }, { status: 403 });
    return Response.json({ success: true, result: url.pathname === '/v1/account'
      ? { accountState: 'open', accountID: '42' } : [{ keyId, scopes: ['trade', 'transfer'] }] });
  });
  const verify = () => ondoAdapter().validate({ keyId, apiSecret });
  await assert.rejects(verify(), /Transfer/);
  for (const [source, expected] of [['ip_not_permitted', 'ondo_ip'], ['signature_mismatch', 'ondo_signature'],
    ['timestamp_too_far', 'ondo_clock'], ['key_doesnt_have_scope', 'ondo_scope']]) {
    code = source;
    await assert.rejects(verify(), e => e.code === expected && !e.message.includes('private upstream'));
  }
});

test('EVM connections normalize the key once, persist it encrypted and revalidate the same account', async t => {
  const store = tradingStore(':memory:', randomBytes(32), 'mainnet');
  t.mock.method(globalThis, 'fetch', async () => Response.json([{ address: signer, validUntil: null }]));
  const adapters = {
    tradexyz: tradeXyzAdapter('mainnet'),
    risex: riseAdapter('mainnet', async () => ({ data: { status: 1 } })),
    txflow: txFlowAdapter('mainnet', async () => ({ success: true, code: 0, data: { agent: signer, user: account } })),
  };
  for (const [venue, adapter] of Object.entries(adapters)) {
    const owner = 'did:privy:fixture';
    await verifyAndSave(store, owner, venue, adapter, { account, agentKey: agentKey.slice(2) });
    const saved = store.getConnection(owner, venue);
    assert.equal(saved.account, account);
    assert.ok(saved.agentKey === agentKey);
    assert.equal(await adapter.validate(saved), account);
    assert.equal(store.getConnection('did:privy:other', venue), undefined);
  }
});
