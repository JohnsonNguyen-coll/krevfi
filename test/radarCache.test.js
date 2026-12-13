import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createRadarCache } from '../backend/radarCache.js';
import { fundingResponse } from '../backend/funding.js';
import { nativeSources } from '../backend/fundingSources.js';

function fixture() {
  const records = new Map();
  const client = Object.assign(new EventEmitter(), {
    status: 'ready',
    async getBuffer(key) { return records.get(key); },
    async set(key, data, mode, ttl) {
      records.set(key, data);
      client.expiry = [mode, ttl];
    },
  });
  return { client, records };
}

test('two processes reuse compressed results without extending expiry', async () => {
  const { client, records } = fixture();
  let now = 1000, requests = 0;
  const read = cache => cache.get('x', 30000, async () => [++requests], Array.isArray);
  const a = createRadarCache('', client, () => now);
  const b = createRadarCache('', client, () => now);
  assert.deepEqual(await Promise.all([read(a), read(a)]), [[1], [1]]);
  assert.deepEqual(client.expiry, ['PX', 30000]);
  assert.ok(Buffer.isBuffer([...records.values()][0]));
  now += 29999;
  assert.deepEqual(await read(b), [1]);
  now++;
  assert.deepEqual(await read(b), [2]);
});

test('failed loads retry, pending backfills stay local and Redis outages bypass remote reads', async t => {
  t.mock.method(console, 'warn', () => {});
  const { client, records } = fixture();
  const cache = createRadarCache('', client);
  const read = load => cache.get('x', 30000, load, row => !row.pending);
  await assert.rejects(read(async () => { throw Error('source'); }), /source/);
  await read(async () => ({ pending: true }));
  assert.deepEqual(await read(() => null), { pending: true });
  assert.equal(records.size, 0);
  let reads = 0;
  client.getBuffer = async () => { reads++; throw Error('timeout'); };
  for (const id of ['a', 'b']) assert.equal(await cache.get(id, 30000, () => id, Boolean), id);
  assert.equal(reads, 1);
});

test('a Decibel backfill retries independently of the shared featured scan', async t => {
  const { client } = fixture();
  const start = Date.UTC(2025, 0, 1);
  const end = start + 3600000;
  let reads = 0, pending = true;
  const data = { symbol: 'BTC', rows: [{ time: start, rate: 0.01 }] };
  for (const venue of Object.keys(nativeSources)) {
    t.mock.method(nativeSources, venue, async () => { reads++; return data; });
  }
  async function scan() {
    let result;
    const url = '/api/funding/scan?start=' + new Date(start).toISOString() + '&end=' + new Date(end).toISOString();
    await fundingResponse({ method: 'GET', url }, {
      writeHead(status) { assert.equal(status, 200); },
      end(body) { result = JSON.parse(body); },
    }, null, null, async () => ({ ...data, pending }), createRadarCache('', client));
    return result;
  }
  assert.equal((await scan()).decibelPending, true);
  const first = reads;
  assert.ok(first > 0);
  pending = false;
  const result = await scan();
  assert.equal(result.decibelPending, false);
  assert.equal(reads, first);
  assert.equal(result.series.find(row => row.venue === 'decibel').settledTotal, 0.01);
});

test('local mode needs no Redis URL and evicts the least recently used entry', async () => {
  const cache = createRadarCache();
  let loads = 0;
  const read = id => cache.get(id, 30000, () => ++loads, Boolean);
  for (let i = 0; i < 128; i++) await read(i);
  assert.equal(await read(0), 1);
  await read(128);
  assert.equal(await read(1), 130);
  cache.close();
});

test('cache budgets count both reads and writes across keys without blocking source loads', async () => {
  const { client } = fixture();
  let commands = 0, now = 0;
  client.getBuffer = async () => { commands++; };
  client.set = async () => { commands++; };
  const cache = createRadarCache('', client, () => now);
  const read = id => cache.get(id, 30000, () => id, Boolean);
  await Promise.all(Array.from({ length: 16 }, (_, i) => read(i + 1)));
  assert.equal(commands, 32);
  assert.equal(await read(17), 17);
  assert.equal(commands, 32);
  now += 60000;
  for (let i = 18; i <= 30; i++) assert.equal(await read(i), i);
  assert.equal(commands, 40);
  assert.equal(await read(30), 30);
  assert.equal(commands, 40);
});

test('Upstash quota errors on GET or SET pause Redis for an hour and preserve results', async t => {
  t.mock.method(console, 'warn', () => {});
  for (const method of ['getBuffer', 'set']) {
    const { client } = fixture();
    let now = 0, attempts = 0;
    client[method] = async () => { attempts++; throw Error('ERR max requests limit exceeded'); };
    const cache = createRadarCache('', client, () => now);
    const read = id => cache.get(id, 30000, () => id, Boolean);
    assert.equal(await read('a'), 'a');
    now += 3599999;
    client.emit('ready');
    assert.equal(await read('b'), 'b');
    assert.equal(attempts, 1);
    now++;
    assert.equal(await read('c'), 'c');
    assert.equal(attempts, 2);
  }
});

test('large compressed values stay local and concurrent identical reads use one GET and SET', async () => {
  const { randomBytes } = await import('node:crypto');
  const { client, records } = fixture();
  let gets = 0, loads = 0;
  client.getBuffer = async () => { gets++; };
  const cache = createRadarCache('', client);
  const value = randomBytes(20000).toString('hex');
  const read = (key, data) => cache.get(key, 30000, () => { loads++; return data; }, Boolean);
  await Promise.all(Array.from({ length: 100 }, () => read('same', 'small')));
  assert.deepEqual([gets, loads, records.size], [1, 1, 1]);
  assert.equal(await read('large', value), value);
  assert.equal(await read('large', 'replacement'), value);
  assert.deepEqual([gets, loads, records.size], [2, 2, 1]);
});
