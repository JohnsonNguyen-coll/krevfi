import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createHmac, randomUUID } from 'node:crypto';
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
    constructor(url, options) {
      super();
      fixture.url = url;
      fixture.options = options;
      queueMicrotask(() => {
        if (fixture.upgradeStatus) this.emit('unexpected-response', null, {
          statusCode: fixture.upgradeStatus, destroy() { fixture.destroyed = true; },
        });
        else this.emit('open');
      });
    }
    send(raw) {
      const message = JSON.parse(raw);
      fixture.commands.push(message.type);
      fixture.auth = message.params.hmac;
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
  return { fixture, id, credentials, verify: () => adapter.validate(credentials) };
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

test('QFEX signs both WebSocket upgrade and auth with independent nonces', async t => {
  const { fixture, credentials, verify } = setup(t);
  await verify();
  assert.equal(fixture.url, 'wss://trade.qfex.com/');
  const { headers, followRedirects } = fixture.options;
  assert.equal(followRedirects, false);
  const signature = (nonce, time) => createHmac('sha256', credentials.secret)
    .update(nonce + ':' + time).digest('hex');
  assert.equal(headers['x-qfex-public-key'], credentials.publicKey);
  assert.match(headers['x-qfex-nonce'], /^[a-f0-9]{32}$/);
  assert.match(headers['x-qfex-timestamp'], /^\d+$/);
  assert.equal(headers['x-qfex-hmac-signature'], signature(headers['x-qfex-nonce'], headers['x-qfex-timestamp']));
  const auth = fixture.auth;
  assert.notEqual(auth.nonce, headers['x-qfex-nonce']);
  assert.equal(auth.signature, signature(auth.nonce, auth.unix_ts));
  assert.ok(!JSON.stringify([headers, auth]).includes(credentials.secret));
});

test('QFEX reports rejected upgrades without sending any WebSocket frames', async t => {
  const { fixture, verify } = setup(t);
  for (const [status, code] of [[401, 'qfex_upgrade_auth'], [403, 'qfex_upgrade_access'],
    [429, 'qfex_rate_limit'], [451, 'venue_region'], [503, 'qfex_upgrade_failed']]) {
    fixture.upgradeStatus = status;
    fixture.destroyed = false;
    await assert.rejects(verify(), { code });
    assert.equal(fixture.destroyed, true);
    assert.deepEqual(fixture.commands, []);
  }
});
