import { Redis } from 'ioredis';
import { gzip, gunzip } from 'node:zlib';
import { promisify } from 'node:util';

const pack = promisify(gzip);
const unpack = promisify(gunzip);
// One continuous process at 8/min uses at most 357,152 GET/SETs over 31 days.
const burst = 32;
const maxSharedBytes = 16 * 1024;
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

export function configuredRadarCache(config) {
  return createRadarCache(config.KREVFI_REDIS_URL, undefined, Date.now, config.KREVFI_REDIS_COMMANDS_PER_MINUTE);
}

export function createRadarCache(url, client, clock = Date.now, perMinute = 8) {
  const local = new Map();
  const pending = new Map();
  let bytes = 0;
  let retryAt = 0;
  const rate = Number(perMinute);
  const refill = (Number.isFinite(rate) && rate > 0 ? Math.min(rate, 8) : 8) / 60_000;
  let tokens = burst;
  let last = clock();
  function takeCommand() {
    const now = clock();
    if (client?.status !== 'ready' || now < retryAt) return false;
    tokens = Math.min(burst, tokens + Math.max(0, now - last) * refill);
    last = Math.max(last, now);
    if (tokens < 1) return false;
    tokens--;
    return true;
  }

  function backoff(error) {
    if (clock() >= retryAt) console.warn('Radar Redis unavailable. Using local cache.');
    const quota = /max requests limit exceeded/i.test(error?.message ?? '');
    retryAt = Math.max(retryAt, clock() + (quota ? 3_600_000 : 30_000));
  }
  try { client ??= connect(url?.trim()); }
  catch { backoff(); }
  client?.on('error', backoff);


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
    if (hit || takeCommand()) {
      try {
        const data = hit?.data ?? await client.getBuffer(key);
        if (data && data.length <= maxBytes) {
          const { expires, value } = JSON.parse(await unpack(data, { maxOutputLength: 8 * maxBytes }));
          if (Number.isFinite(expires) && expires > clock() && expires <= clock() + ttl && (hit || share(value))) {
            remember(key, data, expires);
            return value;
          }
        }
      } catch (error) { backoff(error); }
    }

    const value = await load();
    const shared = share(value);
    // A shorter TTL lets incomplete scans retry without repeating every venue request.
    const lifetime = shared === true ? ttl : shared || 5000;
    const expires = clock() + lifetime;
    try {
      const data = await pack(JSON.stringify({ expires, value }), { level: 1 });
      remember(key, data, expires);
      if (shared && data.length <= maxSharedBytes && takeCommand()) {
        void client.set(key, data, 'PX', lifetime).catch(backoff);
      }
    } catch { /* A cache failure must never discard a successful upstream result. */ }
    return value;
  }

  return {
    get(id, ttl, load, share) {
      const key = 'krevfi:radar:v2:' + id;
      if (!pending.has(key)) {
        pending.set(key, resolve(key, ttl, load, share).finally(() => pending.delete(key)));
      }
      return pending.get(key);
    },
    close() { client?.disconnect(); },
  };
}
