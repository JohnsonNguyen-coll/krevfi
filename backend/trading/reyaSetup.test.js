import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import test from 'node:test';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { reyaPermissionTypedData } from '../../frontend/src/features/trading/reyaPermission.js';
import { createReyaSetup, readReyaPerpAccounts, ReyaAccountsUnavailable } from './reyaSetup.js';
import { tradingStore } from './store.js';

const owner = 'did:privy:reya-test';

test('Reya treats only the documented no-accounts response as an empty wallet', async () => {
  const { address } = privateKeyToAccount(generatePrivateKey());
  const read = (body, status) => readReyaPerpAccounts(address, async () => Response.json(body, { status }));
  assert.deepEqual(await read({ error: 'NO_ACCOUNTS_FOUND_ERROR' }, 400), []);
  assert.deepEqual(await read([{ accountId: 42, type: 'MAINPERP' }, { accountId: 43, type: 'SPOT' }], 200),
    [{ id: '42', name: undefined, type: 'MAINPERP' }]);
  await assert.rejects(read({ error: 'OTHER_ERROR' }, 400), ReyaAccountsUnavailable);
  await assert.rejects(read({ error: 'NO_ACCOUNTS_FOUND_ERROR' }, 503), ReyaAccountsUnavailable);
});

function fixture(relayError) {
  const store = tradingStore(':memory:', randomBytes(32), 'mainnet');
  const wallet = privateKeyToAccount(generatePrivateKey());
  let authorized = false;
  const relayed = [];
  const dependencies = {
    accounts: async address => address === wallet.address.toLowerCase() ? [{ id: '42', name: 'Main', type: 'MAINPERP' }] : [],
    permission: async address => authorized && address === wallet.address.toLowerCase(),
    relay: async (setup, signature) => {
      relayed.push({ address: setup.address, signature });
      if (relayError) throw relayError;
      return { txSubmitted: true };
    },
  };
  return {
    store, wallet, setup: createReyaSetup(store, dependencies), relayed,
    reopen: () => createReyaSetup(store, dependencies),
    approve: () => { authorized = true; },
  };
}

test('Reya finds only accounts for the picked wallet and binds signer to the selected account', async () => {
  const { setup, wallet, store } = fixture();
  assert.deepEqual(await setup.list(wallet.address), [{ id: '42', name: 'Main', type: 'MAINPERP' }]);
  await assert.rejects(setup.prepare(owner, { ownerWallet: wallet.address, accountId: '43' }), /perp account owned/);
  const result = await setup.prepare(owner, { ownerWallet: wallet.address, accountId: '42' });
  assert.equal(result.state, 'sign');
  assert.deepEqual(Object.keys(result).sort(), ['address', 'deadline', 'state']);
  assert.equal(store.getConnection(owner, 'reya'), undefined);
  await assert.rejects(setup.authorize('did:privy:other', '0x'), /Start a new/);
});

test('Reya rejects signatures from the wrong wallet and does not call the relay', async () => {
  const { setup, wallet, relayed } = fixture();
  const draft = await setup.prepare(owner, { ownerWallet: wallet.address, accountId: '42' });
  const otherWallet = privateKeyToAccount(generatePrivateKey());
  const signature = await otherWallet.signTypedData(reyaPermissionTypedData(wallet.address, draft.address, draft.deadline));
  await assert.rejects(setup.authorize(owner, signature), /wallet that owns/);
  assert.equal(relayed.length, 0);
});

test('Reya submits one approval, waits for permission, and then saves the signer', async () => {
  const { setup, wallet, store, relayed, reopen, approve } = fixture();
  const draft = await setup.prepare(owner, { ownerWallet: wallet.address, accountId: '42' });
  const signature = await wallet.signTypedData(reyaPermissionTypedData(wallet.address, draft.address, draft.deadline));
  assert.deepEqual(await setup.authorize(owner, signature), { state: 'pending' });
  assert.equal(relayed.length, 1);
  assert.equal(store.getConnection(owner, 'reya'), undefined);

  const resumed = reopen();
  assert.deepEqual(await resumed.prepare(owner, { ownerWallet: wallet.address, accountId: '42' }), { state: 'pending' });
  assert.deepEqual(await resumed.authorize(owner, signature), { state: 'pending' });
  assert.equal(relayed.length, 1);

  approve();
  assert.deepEqual(await resumed.finish(owner), { state: 'connected' });
  const connection = store.getConnection(owner, 'reya');
  assert.equal(connection.account, wallet.address.toLowerCase() + ':42');
  assert.equal(privateKeyToAccount(connection.agentKey).address, draft.address);
  assert.equal(store.getReyaSetup(owner), undefined);
});

test('Reya distinguishes a declined relay from an uncertain submission', async () => {
  for (const status of [403, 503]) {
    const { setup, wallet, store, relayed } = fixture(new Error('Upstream HTTP ' + status));
    const input = { ownerWallet: wallet.address, accountId: '42' };
    const draft = await setup.prepare(owner, input);
    const signature = await wallet.signTypedData(reyaPermissionTypedData(wallet.address, draft.address, draft.deadline));
    if (status === 403) {
      await assert.rejects(setup.authorize(owner, signature), /rejected/);
      assert.equal((await setup.prepare(owner, input)).state, 'sign');
    } else {
      assert.equal((await setup.authorize(owner, signature)).state, 'pending');
      assert.equal((await setup.prepare(owner, input)).state, 'pending');
    }
    assert.equal(relayed.length, 1);
    assert.equal(store.getConnection(owner, 'reya'), undefined);
  }
});
