import assert from 'node:assert/strict';
import test from 'node:test';
import { Account } from '@aptos-labs/ts-sdk';
import { connectionFailure, verifyAndSave } from './connectionErrors.js';
import { decibelAdapter, decibelOwner } from './decibel.js';

test('Decibel distinguishes the signer, missing subaccount, grants and service errors', async t => {
  const wallet = Account.generate();
  const signer = wallet.accountAddress.toString();
  const account = Account.generate().accountAddress.toString();
  const credentials = { subaccount: account, apiWalletKey: wallet.privateKey.toString() };
  const adapter = decibelAdapter('test');
  let status = 404;
  let viewStatus = 400;
  const grants = [];
  t.mock.method(globalThis, 'fetch', async url => {
    assert.ok(!String(url).includes(credentials.apiWalletKey));
    if (url.pathname === '/v1/view' && viewStatus !== 200) return Response.json({}, { status: viewStatus });
    if (status === 404) await new Promise(resolve => setTimeout(resolve, 10));
    return url.pathname === '/v1/view' ? Response.json([{ entries: grants }])
      : Response.json({ cross_available_to_trade: 0 }, { status });
  });
  await assert.rejects(adapter.validate({ ...credentials, subaccount: signer }), { code: 'decibel_signer_address' });
  await assert.rejects(adapter.validate({ ...credentials, apiWalletAddress: account }), { code: 'decibel_key_mismatch' });
  credentials.apiWalletAddress = signer;
  const store = { putConnection: t.mock.fn() };
  const verify = () => verifyAndSave(store, 'user', 'decibel', adapter, credentials);
  await assert.rejects(verify(), { code: 'decibel_subaccount_missing' });
  status = 200;
  await assert.rejects(verify(), { code: 'venue_unavailable' });
  viewStatus = 200;
  status = 403;
  await assert.rejects(verify(), { code: 'decibel_node_access', status: 502 });
  status = 200;
  await assert.rejects(verify(), { code: 'decibel_no_delegation' });
  const permissions = [{ key: { __variant__: 'TradeSpotAllMarkets' }, value: { __variant__: 'Unlimited' } }];
  const entry = { key: signer, value: { perms: { entries: permissions } } };
  grants.push({ ...entry, key: account });
  await assert.rejects(verify(), { code: 'decibel_no_delegation' });
  grants.push(entry);
  await assert.rejects(verify(), { code: 'decibel_permission' });
  const value = { __variant__: 'UnlimitedUntilVia' };
  permissions.unshift({ key: { __variant__: 'TradePerpsAllMarkets' }, value });
  await assert.rejects(verify(), { code: 'decibel_response' });
  value.expiration_time_s = '1';
  await assert.rejects(verify(), { code: 'decibel_expired' });
  assert.equal(store.putConnection.mock.callCount(), 0);
  value.expiration_time_s = String(Math.floor(Date.now() / 1000) + 3600);
  await verify();
  permissions[0].value = { __variant__: 'UnlimitedVia' };
  await verify();
  assert.equal(store.putConnection.mock.callCount(), 2);
});

test('Decibel lookup only returns active subaccounts owned by the supplied address', async t => {
  const adapter = decibelAdapter('test');
  const owner = Account.generate().accountAddress.toString();
  const address = Account.generate().accountAddress.toString();
  const row = { primary_account_address: owner, subaccount_address: address, is_primary: true };
  t.mock.method(globalThis, 'fetch', async url => {
    assert.equal(url.searchParams.get('owner'), owner);
    return Response.json([row, { ...row, is_active: false }, { ...row, primary_account_address: address }]);
  });
  assert.deepEqual(await adapter.subaccounts(owner), [{ address, primary: true }]);
  await assert.rejects(adapter.subaccounts('invalid'), { code: 'decibel_owner' });
});

test('Decibel resolves a subaccount through its verified Aptos owner', async t => {
  const owner = Account.generate().accountAddress.toString();
  const address = Account.generate().accountAddress.toString();
  const adapter = decibelAdapter('test');
  t.mock.method(globalThis, 'fetch', async url => {
    if (url.pathname.includes('/resource/')) return Response.json({ data: { owner } });
    return Response.json(url.searchParams.get('owner') === owner
      ? [{ primary_account_address: owner, subaccount_address: address }] : []);
  });
  assert.deepEqual(await adapter.subaccounts(address), [{ address, primary: false }]);
  assert.deepEqual(await adapter.subaccounts(Account.generate().accountAddress.toString()), []);
});

test('shared connection failures distinguish storage, locks and provider errors without leaking raw details', async () => {
  const store = { putConnection: async () => { throw Error('sensitive details'); } };
  const verify = locked => verifyAndSave(store, 'owner', 'lighter', { validate: async () => '1' }, {}, locked);
  await assert.rejects(verify('2'), { status: 409 });
  await assert.rejects(verify(), error => error.status === 503 && !error.message.includes('sensitive'));
  assert.doesNotMatch(connectionFailure(Error('sensitive details')).message, /sensitive/);
  assert.equal(connectionFailure(Error('Upstream HTTP 429')).status, 429);
  assert.equal(connectionFailure(new DOMException('timeout', 'TimeoutError')).status, 504);
});

test('Decibel derives the same mainnet owner for both Ethereum address formats', async t => {
  const wallet = '0xabcdefabcdefabcdefabcdefabcdefabcdefabcd';
  const owner = '0x99f56c374f7923bd84a69c0a993ea0bb9ec6c220e32cd4f173dcfb2ce692a537';
  assert.equal(decibelOwner(wallet), owner);
  assert.equal(decibelOwner(wallet.replace('abc', 'AbC')), owner);
  assert.throws(() => decibelOwner('0x123'), { code: 'decibel_owner' });
  const addresses = [Account.generate(), Account.generate()].map(a => a.accountAddress.toString());
  t.mock.method(globalThis, 'fetch', async url => {
    assert.equal(url.searchParams.get('owner'), owner);
    return Response.json(addresses.map((subaccount_address, i) => ({
      subaccount_address, primary_account_address: owner, is_primary: i === 1,
    })));
  });
  assert.deepEqual(await decibelAdapter('test').subaccounts(wallet), [
    { address: addresses[0], primary: false }, { address: addresses[1], primary: true },
  ]);
});
