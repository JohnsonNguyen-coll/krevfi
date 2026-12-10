const hour = 3_600_000;

export async function requestJson(host, path, params = {}, options = {}) {
  const url = new URL(path, host);
  url.search = new URLSearchParams(params).toString();
  const response = await fetch(url, {
    ...options, redirect: 'error', signal: AbortSignal.timeout(9000),
    headers: { Accept: 'application/json', ...options.headers },
  });
  if (!response.ok) throw new Error('Upstream HTTP ' + response.status);
  return response.json();
}

export const asRows = input => {
  if (!Array.isArray(input)) throw new Error('Unexpected funding response');
  return input;
};

export function amount(value) {
  return (typeof value === 'string' && value.trim() || typeof value === 'number') ? Number(value) : NaN;
}

function memoCatalog(load) {
  let cached, expires = 0;
  return async () => {
    if (Date.now() >= expires) {
      cached = load().catch(error => { expires = 0; throw error; });
      expires = Date.now() + 5 * 60_000;
    }
    return cached;
  };
}

const lighterHost = 'https://mainnet.zklighter.elliot.ai';
const riseHost = 'https://api.rise.trade';
const lighterMarkets = memoCatalog(async () => asRows((await requestJson(lighterHost, '/api/v1/orderBooks')).order_books));
const riseMarkets = memoCatalog(async () => asRows((await requestJson(riseHost, '/v1/markets')).data?.markets));
const nanos = ms => String(BigInt(ms) * 1_000_000n);
const iso = ms => new Date(ms).toISOString();

export const nativeSources = {
  async tradexyz(asset, start, end) {
    if (asset.coin) return;
    const symbol = 'xyz:' + asset.id;
    const payload = await requestJson('https://api.hyperliquid.xyz', '/info', {}, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ type: 'fundingHistory', coin: symbol, startTime: start, endTime: end - 1 }),
    });
    return { symbol, rows: asRows(payload).map(row => ({ time: amount(row.time), rate: amount(row.fundingRate) })) };
  },

  async qfex(asset, start, end) {
    if (asset.coin) return;
    const symbol = asset.id + '-USD';
    const payload = await requestJson('https://api.qfex.com', '/funding/' + symbol, {
      intervalMinutes: 60, fromISO: iso(start), toISO: iso(end),
    });
    return { symbol, rows: asRows(payload.data).map(row => ({ time: Date.parse(row.windowStart), rate: amount(row.rate) })) };
  },

  async lighter(asset, start, end) {
    const symbol = asset.id;
    const market = (await lighterMarkets()).find(row => row.symbol === symbol && row.market_type === 'perp' && row.status === 'active');
    if (!market) return;
    const payload = await requestJson(lighterHost, '/api/v1/fundings', {
      market_id: market.market_id, resolution: '1h', start_timestamp: start - hour, end_timestamp: end, count_back: 0,
    });
    return { symbol, rows: asRows(payload.fundings).map(row => ({
      time: amount(row.timestamp) * 1000,
      rate: ['long', 'short'].includes(row.direction) ? Math.abs(amount(row.rate)) / 100 * (row.direction === 'short' ? -1 : 1) : NaN,
    })) };
  },

  async ondo(asset, start, end) {
    const symbol = asset.id + '-USD.P';
    const rows = [];
    let cursor;
    for (let page = 0; page < 10; page++) {
      const payload = await requestJson('https://api.ondoperps.xyz', '/v1/perps/funding_rate_history', {
        market: symbol, startTime: start, endTime: end, limit: 500, ...(cursor ? { cursor } : {}),
      });
      rows.push(...asRows(payload.result).map(row => ({ time: Date.parse(row.time), rate: amount(row.fundingRate) })));
      const next = payload.pageInfo?.nextCursor;
      if (!next) return { symbol, rows };
      if (next === cursor) break;
      cursor = next;
    }
    throw new Error('Ondo history pagination did not terminate');
  },

  async arcus(asset, start, end) {
    const symbol = asset.id + '-USD';
    const payload = await requestJson('https://api.arcus.xyz', '/v1/fundingRates', {
      market: symbol, limit: 1000, from: start * 1000, to: end * 1000,
    });
    return { symbol, rows: asRows(payload.fundingRates).map(row => ({ time: amount(row.time) / 1000, rate: amount(row.fundingRate) })) };
  },

  async risex(asset, start, end) {
    const market = (await riseMarkets()).find(row => row.active &&
      row.display_base_asset_symbol?.split('/')[0] === asset.id &&
      (asset.coin ? row.category === 'crypto' : row.category === 'stocks'));
    if (!market) return;
    const periodMinutes = amount(market.funding_interval) / 60_000_000_000;
    const rows = [];
    for (let page = 1; page <= 5; page++) {
      const payload = await requestJson(riseHost, '/v1/markets/id/' + encodeURIComponent(market.market_id) + '/funding-rate-history', {
        start_time: nanos(start), end_time: nanos(end), page, limit: 1000,
      });
      rows.push(...asRows(payload.data?.records).map(row => ({ time: amount(row.end_time) / 1_000_000, rate: amount(row.funding_rate) })));
      if (!payload.data.has_next_page) return { symbol: market.config.name, rows, periodMinutes };
    }
    throw new Error('RISEx history pagination did not terminate');
  },

  async bullet(asset, start, end) {
    if (!asset.coin) return;
    const symbol = asset.id + '-USD';
    const payload = await requestJson('https://tradingapi.bullet.xyz', '/fapi/v1/fundingRate', {
      symbol, startTime: start * 1000, endTime: end * 1000, limit: Math.min(1000, Math.ceil((end - start) / hour) + 2),
    });
    return { symbol, rows: asRows(payload).map(row => ({ time: amount(row.fundingTime) / 1000, rate: amount(row.fundingRate) })) };
  },
};

const defaultHistorySlugs = ['reya', 'txflow', 'decibel'];

export async function managedHistories(asset, start, end, key, slugs = defaultHistorySlugs) {
  if (!key) return new Map();
  const payload = await requestJson('https://api.loris.tools', '/funding/settlement', {
    symbol: asset.id, exchanges: slugs.join(','), start: iso(start), end: iso(end),
  }, { headers: { 'X-Api-Key': key } });
  if (payload.unit !== 'bps_8h' || payload.resolution !== 'settlement') throw new Error('Unexpected settlement data units');
  return new Map(slugs.map(venue => {
    const entries = asRows(payload.series?.[venue] ?? []);
    const intervals = new Set(entries.map(row => row.intervalMinutes));
    if (!entries.length || intervals.size !== 1) return [venue, undefined];
    const periodMinutes = [...intervals][0];
    if (!Number.isInteger(periodMinutes) || periodMinutes <= 0 || periodMinutes > 1440) return [venue, undefined];
    return [venue, {
      symbol: asset.id,
      periodMinutes,
      truncated: Boolean(payload.notices?.length),
      rows: entries.map(row => ({
        time: Date.parse(row.timestamp ?? row.t),
        rate: amount(row.y) / 10_000 * periodMinutes / 480,
      })),
    }];
  }));
}

const txflowMarkets = memoCatalog(async () => asRows((await txflow('perpMeta')).data?.universe));

function txflow(type, params = {}) {
  return requestJson('https://rpc.txflow.com', '/info', {}, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'x-api-version': '2026-08-16' },
    body: JSON.stringify({ type, ...params }),
  });
}

export async function txflowCurrent(asset) {
  const market = (await txflowMarkets()).find(row => row.baseCurrency === asset.id && row.quoteCurrency === 'USDC' && !row.delisted);
  if (!market) return;
  const { data } = await txflow('activeAssetCtx', { coin: String(market.index) });
  const rate = amount(data?.nodeCtx?.funding) / 100;
  const periodMinutes = (amount(data?.nodeCtx?.nextFundingTime) - amount(data?.nodeCtx?.prevFundingTime)) / 60_000;
  if (Number.isFinite(rate) && periodMinutes > 0) return { rate, periodMinutes, time: amount(data.blockTime) };
}

const reyaMarkets = memoCatalog(async () => asRows(await requestJson('https://api.reya.xyz', '/v2/perpMarkets/summary')));

export async function reyaCurrent(asset) {
  if (!asset.coin) return;
  const market = (await reyaMarkets()).find(row => row.symbol === asset.id + 'RUSDPERP' && row.status === 'TRADING');
  if (!market) return;
  const rate = amount(market.fundingRate);
  if (Number.isFinite(rate)) return { rate, periodMinutes: 60, time: amount(market.updatedAt) };
}
