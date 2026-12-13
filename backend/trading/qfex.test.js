import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { qfexAdapter } from './qfex.js';

function setup(t) {
  const id = randomUUID();
  const credentials = { publicKey: 'qfex_pub_' + randomUUID(), secret: randomUUID() };
  const fixture = {
    accounts: [{ account_id: randomUUID(), is_master: false }, { account_id: id, is_master: true }],
    reply: { authenticated: true }, status: 200, commands: [],
  };
  class FakeSocket extends EventEmitter {
    constructor() {
      super();
      queueMicrotask(() => this.emit('open'));
    }
    send(raw) {
      fixture.commands.push(JSON.parse(raw).type);
      this.emit('message', JSON.stringify(fixture.reply));
    }
    terminate() { this.emit('close'); }
  }
  t.mock.method(globalThis, 'fetch', async url => {
    assert.equal(url.searchParams.get('api_version'), '2026-10-29');
    if (url.pathname === '/user/positions')
      return Response.json({ positions: null, balance: { available_balance: 0 } });
    assert.equal(url.pathname, '/user/subaccounts/balance');
    return Response.json({ accounts: fixture.accounts }, { status: fixture.status });
  });
  const adapter = qfexAdapter('mainnet', FakeSocket);
  return { fixture, id, verify: () => adapter.validate(credentials) };
}

test('QFEX accepts a zero balance without waiting for a WebSocket balance event', async t => {
  const { fixture, id, verify } = setup(t);
  assert.equal(await verify(), id);
  assert.deepEqual(fixture.commands, ['auth']);
});

test('QFEX rejects missing or ambiguous primary accounts and invalid IDs', async t => {
  const { fixture, verify } = setup(t);
  fixture.accounts[0].is_master = true;
  await assert.rejects(verify(), { code: 'qfex_identity' });
  fixture.accounts.pop();
  fixture.accounts[0].account_id = '00000000-0000-0000-0000-000000000000';
  await assert.rejects(verify(), { code: 'qfex_identity' });
  fixture.accounts = [];
  await assert.rejects(verify(), { code: 'qfex_primary' });
});

test('QFEX distinguishes REST and WebSocket failures without reflecting server data', async t => {
  const { fixture, verify } = setup(t);
  fixture.status = 403;
  await assert.rejects(verify(), { code: 'qfex_permissions', message: /View balance/ });
  fixture.status = 401;
  await assert.rejects(verify(), { code: 'qfex_rest_auth' });
  fixture.status = 200;
  fixture.reply = { authenticated: false };
  await assert.rejects(verify(), { code: 'qfex_ws_auth' });
  for (const [error_code, code] of [['KycRequired', 'qfex_kyc'], ['TncRequired', 'qfex_terms'],
    ['PermissionDenied', 'qfex_ws_permission'], ['RateLimited', 'qfex_rate_limit'], ['unknown', 'qfex_ws_rejected']]) {
    fixture.reply = { err: { error_code, incoming_message: 'sensitive', message: 'sensitive' } };
    await assert.rejects(verify(), e => e.code === code && !e.message.includes('sensitive'));
  }
});
