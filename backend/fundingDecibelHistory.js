import { decibelMarketAddress, decibelPriceEvent } from './fundingDecibel.js';

const fullnode = 'https://api.mainnet.aptoslabs.com/v1';
const archive = 'https://archive.mainnet.aptoslabs.com/v1';
const resource = decibelPriceEvent.replace('PriceUpdateEvent', 'PriceDetails');
const hour = 3_600_000;
const grace = 120_000;
const partsPerMillion = 1_000_000;
const markets = new Map(['BTC', 'ETH', 'SOL'].map(id => [id, '0x' + decibelMarketAddress(id)]));
export const supportsDecibelHistory = id => markets.has(id);
const scaleInteger = /^-?\d+$/;

export function decodeDecibelSnapshot(data, time) {
  const charging = data?.funding_rate_history?.charging_mode;
  const snapshot = data?.price_history?.committed_snapshot;
  const index = snapshot?.funding_index?.index;
  const price = Number(snapshot?.mark_px);
  if (charging?.__variant__ !== 'PeriodicV2' || Number(charging.funding_period_us) !== hour * 1000
      || Number(charging.last_funding_charged_us) !== time * 1000
      || !scaleInteger.test(index ?? '') || !Number.isSafeInteger(price) || price <= 0) return null;
  return { index, price };
}

export function decibelFundingRows(snapshots, first, last) {
  const byTime = new Map(snapshots.map(row => [Number(row.funding_at), row]));
  const rows = [];
  for (let time = first; time <= last; time += hour) {
    const previous = byTime.get(time - hour);
    const current = byTime.get(time);
    if (!previous || !current) continue;
    const delta = BigInt(current.funding_index) - BigInt(previous.funding_index);
    // The Move funding cost divides the index delta by 10^6. Index and mark
    // share the same price units. Normalize the accrued cost by opening notional.
    rows.push({ time, rate: Number(delta) / partsPerMillion / Number(previous.mark_price) });
  }
  return rows;
}

export function createDecibelHistory(pool, apiKey) {
  if (!pool) return undefined;

  const pending = new Set();
  const retryAfter = new Map();
  const anchors = new Map();
  let worker;
  let ledger;

  let nextRequestAt = 0;
  let pauseUntil = 0;
  let oldestVersion = 0;
  let stopped = false;
  let warmTimer;
  const requestSpacing = apiKey ? 100 : 325;

  async function aptos(path, host = fullnode) {
    for (let attempt = 0; attempt < 3; attempt++) {
      let delay = Math.max(nextRequestAt, pauseUntil) - Date.now();
      while (delay > 0 && !stopped) {
        await new Promise(resolve => setTimeout(resolve, Math.min(delay, 1_000)));
        delay = Math.max(nextRequestAt, pauseUntil) - Date.now();
      }
      if (stopped) throw new Error('Decibel backfill is stopping.');
      nextRequestAt = Date.now() + requestSpacing;
      const response = await fetch(host + path, {
        headers: apiKey ? { Authorization: 'Bearer ' + apiKey } : {},
        signal: AbortSignal.timeout(8_000),
      });
      if (response.ok) return response.json();
      if (response.status === 410 && host === fullnode) return aptos(path, archive);
      if (response.status === 429) {
        const retryAfter = Number(response.headers.get('retry-after')) * 1000;
        if (Date.now() >= pauseUntil) console.warn('Aptos rate limit reached while syncing Decibel funding.');
        pauseUntil = Math.max(pauseUntil, Date.now() + Math.max(60_000, retryAfter || 0));
      } else if (response.status < 500) {
        throw new Error('Aptos HTTP ' + response.status);
      }
    }
    throw new Error('Aptos archive is temporarily unavailable.');
  }

  const hostFor = version => version < oldestVersion + 10_000 ? archive : fullnode;

  async function blockAt(version) {
    const existing = anchors.get(version);
    if (existing) return existing;
    const block = await aptos('/blocks/by_version/' + version, hostFor(version));
    const anchor = { time: Number(block.block_timestamp) / 1000, version: Number(block.last_version) };
    if (!Number.isFinite(anchor.time) || !Number.isSafeInteger(anchor.version)) throw new Error('Invalid Aptos block.');
    if (anchors.size >= 4_096) anchors.delete(anchors.keys().next().value);
    anchors.set(version, anchor);
    return anchor;
  }

  async function hourBlock(time) {
    const target = time + 60_000;
    if (!ledger || ledger.time < target || Date.now() - ledger.time > 5 * 60_000) {
      const head = await aptos('');
      ledger = { time: Number(head.ledger_timestamp) / 1000, version: Number(head.ledger_version) };
      oldestVersion = Number(head.oldest_ledger_version);
    }
    let upper = ledger;
    let lower;
    for (const block of anchors.values()) {
      if (block.time >= time + 15_000 && block.time <= time + 105_000) return block;
      if (block.time < target && (!lower || block.time > lower.time)) lower = block;
      if (block.time > target && block.time < upper.time) upper = block;
    }
    if (!lower) {
      const guessed = Math.max(1, Math.floor(ledger.version - (ledger.time - target + 24 * hour) / 5));
      lower = await blockAt(guessed);
      if (lower.time > time) lower = await blockAt(Math.floor(guessed * 0.9));
    }
    for (let attempt = 0; attempt < 16 && upper.version > lower.version + 1; attempt++) {
      const fraction = attempt % 4 === 3 ? 0.5 : (target - lower.time) / (upper.time - lower.time);
      const estimate = Math.max(lower.version + 1, Math.min(upper.version - 1,
        Math.round(lower.version + (upper.version - lower.version) * fraction)));
      const block = await blockAt(estimate);
      if (block.time >= time + 15_000 && block.time <= time + 105_000) return block;
      if (block.time < target) lower = block;
      else upper = block;
    }
    throw new Error('Aptos block for funding hour not found.');
  }

  async function storeHour(time) {
    const existing = await pool.query('SELECT symbol FROM krevfi.decibel_funding_hours WHERE funding_at = $1', [time]);
    const present = new Set(existing.rows.map(row => row.symbol));
    const missing = [...markets].filter(([symbol]) => !present.has(symbol));
    if (!missing.length) return;
    const block = await hourBlock(time);
    const records = await Promise.allSettled(missing.map(async ([symbol, address]) => {
      const path = '/accounts/' + address + '/resource/' + resource + '?ledger_version=' + block.version;
      const { data } = await aptos(path, hostFor(block.version));
      const sample = decodeDecibelSnapshot(data, time);
      return sample && [symbol, sample];
    }));
    const entries = [];
    for (const result of records) {
      if (result.status !== 'fulfilled' || !result.value) continue;
      const [symbol, sample] = result.value;
      entries.push([symbol, time, sample.index, sample.price, block.version]);
      present.add(symbol);
    }
    if (entries.length) {
      const tuples = entries.map((_, index) => {
        const n = index * 5;
        return `($${n + 1}, $${n + 2}, $${n + 3}, $${n + 4}, $${n + 5})`;
      });
      await pool.query(`INSERT INTO krevfi.decibel_funding_hours
        (symbol, funding_at, funding_index, mark_price, ledger_version)
        VALUES ${tuples.join(', ')} ON CONFLICT DO NOTHING`, entries.flat());
    }
    if (present.size !== markets.size) throw new Error('Aptos did not confirm every Decibel market for the hour.');
  }

  function queue(times) {
    const now = Date.now();
    for (const [time, expires] of retryAfter) if (expires <= now) retryAfter.delete(time);
    for (const time of times) if (!retryAfter.has(time)) pending.add(time);
    if (stopped || worker || !pending.size) return;
    worker = (async () => {
      // Only one process backfills Aptos at a time when the app is replicated.
      const lock = await pool.connect();
      let acquired = false;
      try {
        const { rows } = await lock.query('SELECT pg_try_advisory_lock(649646327) AS acquired');
        acquired = rows[0].acquired;
        if (!acquired) return;
        while (!stopped && pending.size) {
          const batch = [...pending].sort((a, b) => b - a).slice(0, 4);
          await Promise.all(batch.map(async time => {
            try { await storeHour(time); }
            catch { retryAfter.set(time, Date.now() + 60_000); }
            finally { pending.delete(time); }
          }));
        }
        if (!stopped) await pool.query('DELETE FROM krevfi.decibel_funding_hours WHERE funding_at < $1',
          [Date.now() - 32 * 24 * hour]);
      } finally {
        try { if (acquired) await lock.query('SELECT pg_advisory_unlock(649646327)'); }
        finally { lock.release(); }
      }
    })().catch(() => {}).finally(() => {
      pending.clear();
      worker = undefined;
    });
  }

  async function read(asset, start, end) {
    if (!markets.has(asset.id)) return null;
    const first = Math.ceil(start / hour) * hour;
    const last = Math.min(Math.floor((Date.now() - grace) / hour) * hour, Math.ceil(end / hour) * hour - hour);
    if (first > last) return { symbol: asset.id + '/USD', rows: [] };
    const { rows } = await pool.query(`SELECT funding_at, funding_index, mark_price
      FROM krevfi.decibel_funding_hours WHERE symbol = $1 AND funding_at BETWEEN $2 AND $3`,
    [asset.id, first - hour, last]);
    const stored = new Set(rows.map(row => Number(row.funding_at)));
    const missing = [];
    const earliest = Math.floor(Date.now() / hour) * hour - 30 * 24 * hour - hour;
    for (let time = Math.max(first - hour, earliest); time <= last; time += hour) if (!stored.has(time)) missing.push(time);
    queue(missing);
    return { symbol: asset.id + '/USD', rows: decibelFundingRows(rows, first, last), pending: missing.length > 0 };
  }

  read.start = () => {
    if (warmTimer || stopped) return;
    const warm = () => {
      const end = Date.now();
      for (const [id] of markets) void read({ id }, end - 7 * 24 * hour, end).catch(() => {});
    };
    warmTimer = setInterval(warm, 60_000);
    warmTimer.unref();
    warm();
  };
  read.stop = () => {
    stopped = true;
    clearInterval(warmTimer);
    pending.clear();
    return worker;
  };
  return read;
}
