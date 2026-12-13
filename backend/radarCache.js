import { Redis } from 'ioredis';
import { gzip, gunzip } from 'node:zlib';
import { promisify } from 'node:util';

const pack = promisify(gzip);
const unpack = promisify(gunzip);
const maxBytes = 2 * 1024 * 1024;

function connect(url) {
  if (!url) return;
  const address = new URL(url);
  if (address.protocol !== 'rediss:' && !(address.protocol === 'redis:' &&
      ['localhost', '127.0.0.1', '[::1]'].includes(address.hostname))) {
    throw new Error('Use a TLS Redis URL.');
  }
  const redis = new Redis(url, {
    connectTimeout: 2000, commandTimeout: 250, enableOfflineQueue: false,
    maxRetriesPerRequest: 0, autoResendUnfulfilledCommands: false,
    retryStrategy: count => Math.min(30_000, 1000 * count),
  });
  return redis;
}

export function createRadarCache(url, client, clock = Date.now) {
  const local = new Map();
  const pending = new Map();
  let bytes = 0;
  let retryAt = 0;
  function backoff() {
    if (clock() >= retryAt) console.warn('Radar Redis unavailable. Using local cache.');
    retryAt = clock() + 30_000;
  }
  try { client ??= connect(url?.trim()); }
  catch { backoff(); }
  client?.on('error', backoff);
  client?.on('ready', () => { retryAt = 0; });
  const ready = () => client?.status === 'ready' && clock() >= retryAt;

  function forget(key) {
    bytes -= local.get(key).data.length;
    local.delete(key);
  }

  function remember(key, data, expires) {
    if (data.length > maxBytes || expires <= clock()) return;
    if (local.has(key)) forget(key);
    while (local.size >= 128 || bytes + data.length > maxBytes) forget(local.keys().next().value);
    local.set(key, { data, expires });
    bytes += data.length;
  }

  async function resolve(key, ttl, load, share) {
    const cached = local.get(key);
    if (cached && cached.expires <= clock()) forget(key);
    const hit = local.get(key);
    if (hit || ready()) {
      try {
        const data = hit?.data ?? await client.getBuffer(key);
        if (data && data.length <= maxBytes) {
          const { expires, value } = JSON.parse(await unpack(data, { maxOutputLength: 8 * maxBytes }));
          if (Number.isFinite(expires) && expires > clock() && expires <= clock() + ttl && (hit || share(value))) {
            remember(key, data, expires);
            return value;
          }
        }
      } catch { backoff(); }
    }

    const value = await load();
    const shared = share(value);
    // A shorter TTL lets incomplete scans retry without repeating every venue request.
    const lifetime = shared === true ? ttl : shared || 5000;
    const expires = clock() + lifetime;
    try {
      const data = await pack(JSON.stringify({ expires, value }), { level: 1 });
      remember(key, data, expires);
      if (shared && ready() && data.length <= maxBytes) {
        void client.set(key, data, 'PX', lifetime).catch(backoff);
      }
    } catch { /* A cache failure must never discard a successful upstream result. */ }
    return value;
  }

  return {
    get(id, ttl, load, share) {
      const key = 'krevfi:radar:v1:' + id;
      if (!pending.has(key)) {
        pending.set(key, resolve(key, ttl, load, share).finally(() => pending.delete(key)));
      }
      return pending.get(key);
    },
    close() { client?.disconnect(); },
  };
}
