import { decibelMarketAddress, decodeDecibelFunding, isFreshDecibelRate } from './fundingDecibel.js';
import { referenceAssetId, referenceAssetTicker } from './referenceMarkets.js';
import { readQfexFunding } from './fundingQfex.js';

const hour = 3_600_000;

export async function requestJson(host, path, params = {}, options = {}) {
  const url = new URL(path, host);
  url.search = new URLSearchParams(params).toString();
  const { mapHttpError, ...init } = options;
  const response = await fetch(url, {
    ...init, redirect: 'error', signal: AbortSignal.timeout(9000),
    headers: { Accept: 'application/json', ...options.headers },
  });
  if (!response.ok) {
    if (mapHttpError) {
      const error = mapHttpError(await response.json().catch(() => null), response.status);
      if (error) throw error;
    }
    throw new Error('Upstream HTTP ' + response.status);
  }
  return response.json();
}

export const asRows = input => {
  if (!Array.isArray(input)) throw new Error('Unexpected funding response');
  return input;
};

export function amount(value) {
  return (typeof value === 'string' && value.trim() || typeof value === 'number') ? Number(value) : NaN;
}

function memoCatalog(load, ttl = 5 * 60_000) {
  let cached, expires = 0;
  return async () => {
    if (Date.now() >= expires) {
      cached = load().catch(error => { expires = 0; throw error; });
      expires = Date.now() + ttl;
    }
    return cached;
  };
}

const lighterHost = 'https://mainnet.zklighter.elliot.ai';
const riseHost = 'https://api.rise.trade';
const lighterMarkets = memoCatalog(async () => asRows((await requestJson(lighterHost, '/api/v1/orderBooks')).order_books));
const riseMarkets = memoCatalog(async () => asRows((await requestJson(riseHost, '/v1/markets')).data?.markets));
const xyzHost = 'https://api.hyperliquid.xyz';
const qfexHost = 'https://api.qfex.com';
const ondoHost = 'https://api.ondoperps.xyz';
const arcusHost = 'https://api.arcus.xyz';
const bulletHost = 'https://tradingapi.bullet.xyz';
const xyzMarkets = memoCatalog(async () => asRows((await xyz({ type: 'meta', dex: 'xyz' })).universe));
const qfexMarkets = memoCatalog(async () => asRows((await requestJson(qfexHost, '/refdata')).data));
const ondoMarkets = memoCatalog(async () => asRows((await requestJson(ondoHost, '/v1/markets')).result?.perps?.tradingPairs));
const arcusMarkets = memoCatalog(async () => asRows((await requestJson(arcusHost, '/v1/markets')).markets));
const bulletMarkets = memoCatalog(async () => asRows((await requestJson(bulletHost, '/fapi/v1/exchangeInfo')).symbols));
const nanos = ms => String(BigInt(ms) * 1_000_000n);
const iso = ms => new Date(ms).toISOString();

function xyz(input) {
  return requestJson(xyzHost, '/info', {}, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input),
  });
}

const listed = {
  async tradexyz() { return (await xyzMarkets()).filter(row => !row.isDelisted && row.name.startsWith('xyz:'))
    .map(row => ({ id: row.name.slice(4), symbol: row.name })); },
  async lighter() { return (await lighterMarkets()).filter(row => row.market_type === 'perp' && row.status === 'active')
    .map(row => ({ id: row.symbol, symbol: row.symbol, marketId: row.market_id })); },
  async ondo() { return (await ondoMarkets()).filter(row => !row.disabled && row.tradingState === 'TRADING' && row.pair?.quote === 'USD')
    .map(row => ({ id: row.pair.base, symbol: row.market, name: row.longName,
      logo: /^https:\/\/cache\.enclave\.market\/tokens\/[A-Za-z0-9._-]+\.svg$/.test(row.logoUrl) ? row.logoUrl : undefined })); },
  async risex() { return (await riseMarkets()).filter(row => row.active && row.quote_asset_symbol === 'USDC')
    .map(row => ({ id: row.display_base_asset_symbol?.split('/')[0], symbol: row.config?.name,
      marketId: row.market_id, periodMinutes: amount(row.funding_interval) / 60_000_000_000 })); },
  async arcus() { return (await arcusMarkets()).filter(row => row.status === 'ONLINE' && row.quoteAsset === 'USD')
    .map(row => ({ id: row.baseAsset, symbol: row.marketDisplayName, name: row.fullAssetName })); },
  async qfex() { return (await qfexMarkets()).filter(row => row.status === 'ACTIVE' && row.quote_asset === 'USD')
    .map(row => ({ id: row.base_asset, symbol: row.symbol })); },
  async bullet() { return (await bulletMarkets()).filter(row => row.status === 'TRADING' && row.quoteAsset === 'USD')
    .map(row => ({ id: row.baseAsset, symbol: row.symbol })); },
  async reya() { return (await reyaMarkets()).filter(row => row.status === 'TRADING' && row.symbol.endsWith('RUSDPERP'))
    .map(row => ({ id: row.symbol.slice(0, -8), symbol: row.symbol })); },
  async txflow() { return (await txflowMarkets()).filter(row => !row.delisted && row.quoteCurrency === 'USDC')
    .map(row => ({ id: row.baseCurrency, symbol: row.name ?? row.baseCurrency, marketId: row.index })); },
};

const validAsset = id => typeof id === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,31}$/.test(id);
export const loadMarketCatalog = memoCatalog(async () => {
  const catalog = new Map();
  const sources = Object.entries(listed);
  const feeds = await Promise.allSettled(sources.map(([, load]) => load()));
  for (const [index, feed] of feeds.entries()) {
    if (feed.status !== 'fulfilled') continue;
    const [venue] = sources[index];
    const compatible = feed.value.flatMap(row => {
      if (!validAsset(row.id) || !row.symbol) return [];
      const id = referenceAssetId(venue, row.id);
      return referenceAssetTicker(venue, id) === row.id ? [{ ...row, id }] : [];
    });
    const markets = Map.groupBy(compatible, row => row.id);
    for (const [id, rows] of markets) {
      const [{ name, logo }] = rows;
      const prev = catalog.get(id);
      const venues = prev?.venues ?? [];
      if (rows.length === 1) venues.push(venue);
      catalog.set(id, { id, name: prev?.name ?? name, logo: prev?.logo ?? logo, venues });
    }
  }
  if (!catalog.size) throw new Error('Market listings are unavailable.');
  return catalog;
});

export async function match(venue, asset) {
  const ticker = referenceAssetTicker(venue, asset.id);
  if (!ticker) return undefined;
  const matches = (await listed[venue]()).filter(row => row.id === ticker);
  return matches.length === 1 ? matches[0] : undefined;
}

async function readReyaHistory(asset, start, end) {
  const market = await match('reya', asset);
  if (!market) return null;
  const symbol = market.symbol;
  const startTime = Math.ceil(start / hour) * hour - hour;
  const endTime = Math.min(Math.ceil(end / hour) * hour - hour, Math.floor((Date.now() - 120_000) / hour) * hour) - 1;
  const rows = [];
  // Candles are limited to 200 per request. Read matching pages for the
  // funding accrued and its opening-price notional.
  for (let cursor = endTime; cursor >= startTime; cursor -= 200 * hour) {
    const first = Math.max(startTime, cursor + 1 - 200 * hour);
    const [history, candles] = await Promise.all([
      requestJson('https://api.reya.xyz', '/v2/fundingRateHistory/' + symbol + '/1h', { startTime: first, endTime: cursor, limit: 200 }),
      requestJson('https://api.reya.xyz', '/v2/candleHistory/' + symbol + '/1h', { endTime: cursor }),
    ]);
    const opens = new Map(asRows(candles.t).map((time, index) => [amount(time) * 1000, amount(candles.o?.[index])]));
    for (const item of asRows(history.data)) {
      const time = amount(item.timestamp);
      const open = opens.get(time);
      if (time < first || time > cursor || !(open > 0)) continue;
      rows.push({ time: time + hour, rate: amount(item.fundingPerUnit) / open });
    }
  }
  return { symbol, periodMinutes: 60, rows };
}

export const nativeSources = {
  reya: readReyaHistory,
  async tradexyz(asset, start, end) {
    const market = await match('tradexyz', asset);
    if (!market) return;
    const { symbol } = market;
    const payload = await xyz({ type: 'fundingHistory', coin: symbol, startTime: start, endTime: end - 1 });
    return { symbol, rows: asRows(payload).map(row => ({ time: amount(row.time), rate: amount(row.fundingRate) })) };
  },

  async qfex(asset, start, end) {
    const market = await match('qfex', asset);
    if (!market) return;
    const { symbol } = market;
    const payload = await requestJson(qfexHost, '/funding/' + encodeURIComponent(symbol), {
      intervalMinutes: 60, fromISO: iso(start), toISO: iso(end),
    });
    return { symbol, rows: asRows(payload.data).map(row => ({ time: Date.parse(row.windowStart), rate: amount(row.rate) })) };
  },

  async lighter(asset, start, end) {
    const market = await match('lighter', asset);
    if (!market) return;
    const { symbol } = market;
    const payload = await requestJson(lighterHost, '/api/v1/fundings', {
      market_id: market.marketId, resolution: '1h', start_timestamp: start - hour, end_timestamp: end, count_back: 0,
    });
    return { symbol, rows: asRows(payload.fundings).map(row => ({
      time: amount(row.timestamp) * 1000,
      rate: ['long', 'short'].includes(row.direction) ? Math.abs(amount(row.rate)) / 100 * (row.direction === 'short' ? -1 : 1) : NaN,
    })) };
  },

  async ondo(asset, start, end) {
    const market = await match('ondo', asset);
    if (!market) return;
    const { symbol } = market;
    const rows = [];
    let cursor;
    for (let page = 0; page < 10; page++) {
      const payload = await requestJson(ondoHost, '/v1/perps/funding_rate_history', {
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
    const market = await match('arcus', asset);
    if (!market) return;
    const { symbol } = market;
    const payload = await requestJson(arcusHost, '/v1/fundingRates', {
      market: symbol, limit: 1000, from: start * 1000, to: end * 1000,
    });
    return { symbol, rows: asRows(payload.fundingRates).map(row => ({ time: amount(row.time) / 1000, rate: amount(row.fundingRate) })) };
  },

  async risex(asset, start, end) {
    const market = await match('risex', asset);
    if (!market) return;
    const { periodMinutes, symbol } = market;
    if (!Number.isFinite(periodMinutes) || periodMinutes <= 0) throw new Error('Invalid RISEx funding interval.');
    const rows = [];
    for (let page = 1; page <= 5; page++) {
      const payload = await requestJson(riseHost, '/v1/markets/id/' + encodeURIComponent(market.marketId) + '/funding-rate-history', {
        start_time: nanos(start), end_time: nanos(end), page, limit: 1000,
      });
      rows.push(...asRows(payload.data?.records).map(row => ({ time: amount(row.end_time) / 1_000_000, rate: amount(row.funding_rate) })));
      if (!payload.data.has_next_page) return { symbol, rows, periodMinutes };
    }
    throw new Error('RISEx history pagination did not terminate');
  },

  async bullet(asset, start, end) {
    const market = await match('bullet', asset);
    if (!market) return;
    const { symbol } = market;
    const payload = await requestJson(bulletHost, '/fapi/v1/fundingRate', {
      symbol, startTime: start * 1000, endTime: end * 1000, limit: Math.min(1000, Math.ceil((end - start) / hour) + 2),
    });
    return { symbol, rows: asRows(payload).map(row => ({ time: amount(row.fundingTime) / 1000, rate: amount(row.fundingRate) })) };
  },
};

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

const reyaMarkets = memoCatalog(async () => asRows(await requestJson('https://api.reya.xyz', '/v2/perpMarkets/summary')), 25_000);

export async function reyaCurrent(asset) {
  const market = (await reyaMarkets()).find(row => row.symbol === asset.id + 'RUSDPERP' && row.status === 'TRADING');
  if (!market) return;
  // Reya reports the hourly-equivalent rate in percentage points.
  const rate = amount(market.fundingRate) / 100;
  if (Number.isFinite(rate)) return { rate, periodMinutes: 60, time: amount(market.updatedAt) };
}

const lighterRates = memoCatalog(async () => asRows((await requestJson(lighterHost, '/api/v1/funding-rates')).funding_rates), 25_000);
const xyzContexts = memoCatalog(() => xyz({ type: 'metaAndAssetCtxs', dex: 'xyz' }), 25_000);
const riseCurrentMarkets = memoCatalog(async () => asRows((await requestJson(riseHost, '/v1/markets')).data?.markets), 25_000);
const arcusCurrentMarkets = memoCatalog(async () => asRows((await requestJson(arcusHost, '/v1/markets')).markets), 25_000);

const aptosHost = 'https://fullnode.mainnet.aptoslabs.com';
const aptosPageSize = 100;
const decibelRecentRates = new Map();

function loadAptosTransactions(params) {
  return requestJson(aptosHost, '/v1/transactions', { limit: aptosPageSize, ...params }).then(asRows);
}

async function readPriorAptosPages(firstVersion, offsets) {
  const pages = await Promise.allSettled(offsets.map(offset => loadAptosTransactions({
    start: firstVersion - offset * aptosPageSize,
  })));
  return pages.flatMap(result => result.status === 'fulfilled' ? [result.value] : []);
}

function saveDecibelRates(pages) {
  for (const [address, rate] of decodeDecibelFunding(pages)) {
    if (rate.time > (decibelRecentRates.get(address)?.time ?? 0)) decibelRecentRates.set(address, rate);
  }
  for (const [address, rate] of decibelRecentRates) {
    if (!isFreshDecibelRate(rate)) decibelRecentRates.delete(address);
  }
}

const decibelSnapshot = memoCatalog(async () => {
  const latest = await loadAptosTransactions();
  const firstVersion = amount(latest[0]?.version);
  if (!Number.isSafeInteger(firstVersion) || firstVersion < aptosPageSize * 9) {
    throw new Error('Aptos returned no recent transactions.');
  }
  // Decibel updates its markets in separate transactions. Share the
  // lookback across asset requests and read older pages only on a miss.
  saveDecibelRates([latest, ...await readPriorAptosPages(firstVersion, [1, 2, 3, 4])]);
  let older;
  return {
    readOlder() {
      older ??= readPriorAptosPages(firstVersion, [5, 6, 7, 8, 9]).then(saveDecibelRates);
      return older;
    },
  };
}, 25_000);

export const currentSources = {
  async lighter(asset) {
    const market = await match('lighter', asset);
    if (!market) return;
    const row = (await lighterRates()).find(item => item.exchange === 'lighter' && amount(item.market_id) === amount(market.marketId));
    // The cross-exchange endpoint quotes Lighter's rate as an eight-hour fraction.
    return { rate: amount(row?.rate) / 8, periodMinutes: 60 };
  },
  async tradexyz(asset) {
    const ticker = referenceAssetTicker('tradexyz', asset.id);
    if (!ticker) return;
    const [meta, contexts] = await xyzContexts();
    const index = asRows(meta.universe).findIndex(row => !row.isDelisted && row.name === 'xyz:' + ticker);
    return { rate: amount(contexts[index]?.funding), periodMinutes: 60 };
  },
  async ondo(asset) {
    const market = await match('ondo', asset);
    if (!market) return;
    const { result } = await requestJson(ondoHost, '/v1/perps/funding_rates', { market: market.symbol });
    if (result?.market === market.symbol) return { rate: amount(result.rate), periodMinutes: 60 };
  },
  async qfex(asset) {
    const market = await match('qfex', asset);
    if (!market) return;
    const rate = await readQfexFunding(market.symbol);
    return { rate, periodMinutes: 60 };
  },
  async risex(asset) {
    const market = await match('risex', asset);
    if (!market) return;
    const row = (await riseCurrentMarkets()).find(item => item.market_id === market.marketId && item.active);
    return { rate: amount(row?.current_funding_rate), periodMinutes: amount(row?.funding_interval) / 60_000_000_000 };
  },
  reya: reyaCurrent,
  async arcus(asset) {
    const market = await match('arcus', asset);
    if (!market) return;
    const row = (await arcusCurrentMarkets()).find(item => item.marketDisplayName === market.symbol && item.status === 'ONLINE');
    return { rate: amount(row?.nextFundingRate), periodMinutes: 60 };
  },
  txflow: txflowCurrent,
  async decibel(asset) {
    const address = decibelMarketAddress(asset.id);
    const snapshot = await decibelSnapshot().catch(() => null);
    if (!isFreshDecibelRate(decibelRecentRates.get(address))) await snapshot?.readOlder();
    const rate = decibelRecentRates.get(address);
    if (isFreshDecibelRate(rate)) return rate;
  },
  async bullet(asset) {
    const market = await match('bullet', asset);
    if (!market) return;
    const payload = await requestJson(bulletHost, '/fapi/v1/premiumIndex', { symbol: market.symbol });
    const rows = Array.isArray(payload) ? payload : [payload];
    const row = rows.find(item => item?.symbol === market.symbol);
    return { rate: amount(row?.estimatedFundingRate), periodMinutes: 60 };
  },
};
