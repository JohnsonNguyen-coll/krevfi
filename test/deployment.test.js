import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { WebSocket } from 'ws';
import { createProductionServer } from '../backend/server.js';
import { originPolicy } from '../backend/origins.js';
import { apiOrigin, fundingSocketUrl } from '../frontend/src/api.js';

const ui = 'https://krevfi.example';
const evil = ui + '.evil.example';

test('API and WebSocket use the configured server and retain local development', () => {
  assert.equal(apiOrigin('  '), '');
  assert.equal(apiOrigin(ui + '/'), ui);
  for (const bad of ['http://api.example', 'https://user:pass@api.example', ui + '/api']) {
    assert.throws(() => apiOrigin(bad));
  }
  assert.equal(fundingSocketUrl('BTC', ui).href, 'wss://krevfi.example/api/funding/stream?asset=BTC');
  assert.equal(fundingSocketUrl('ETH', 'http://localhost:4173').protocol, 'ws:');
  assert.throws(() => originPolicy('', true));
  assert.throws(() => originPolicy('https://*.vercel.app', true));
  assert.ok(originPolicy().accepts({ headers: { host: 'localhost:4173', origin: 'http://localhost:4173' } }));
});

async function listen(t) {
  const server = createProductionServer({ KREVFI_ALLOWED_ORIGINS: ui }, undefined, null);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  return 'http://127.0.0.1:' + server.address().port;
}

test('API-only mode handles CORS preflight and refuses unknown browser origins', async t => {
  const base = await listen(t);
  const url = base + '/api/trading/config';
  const preflight = await fetch(url, { method: 'OPTIONS', headers: {
    Origin: ui, 'Access-Control-Request-Method': 'POST',
    'Access-Control-Request-Headers': 'authorization,content-type',
  } });
  assert.equal(preflight.status, 204);
  assert.match(preflight.headers.get('access-control-allow-headers'), /Authorization/);
  const result = await fetch(url, { headers: { Origin: ui } });
  assert.equal(result.headers.get('access-control-allow-origin'), ui);
  assert.equal((await result.json()).enabled, false);
  for (const origin of [evil, 'null', 'http://krevfi.example']) {
    const denied = await fetch(url, { headers: { origin } });
    assert.equal(denied.status, 403);
    assert.equal(denied.headers.get('access-control-allow-origin'), null);
  }
  assert.equal((await fetch(base + '/app/trade')).status, 404);
});

test('WebSocket upgrade uses the same exact allowlist', async t => {
  t.mock.method(globalThis, 'fetch', async () => { throw Error('No venue calls in tests'); });
  const url = fundingSocketUrl('BTC', await listen(t));
  for (const origin of [evil, undefined, 'null']) {
    const client = new WebSocket(url, { origin });
    const [error] = await once(client, 'error');
    assert.match(error.message, /403/);
  }
  const client = new WebSocket(url, { origin: ui });
  await once(client, 'open');
  client.close();
  await once(client, 'close');
});
