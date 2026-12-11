import { amount } from './fundingSources.js';
import { qfexFundingRate } from './fundingQfex.js';

const assetContext = (method, coin) => ({ method, subscription: { type: 'activeAssetCtx', coin } });
const contextFor = (message, coin) => message?.channel === 'activeAssetCtx' && message.data?.coin === coin
  ? message.data.ctx : undefined;
const reyaChannel = symbol => '/v2/perpMarket/' + symbol + '/summary';

export const fundingStreamSources = {
  lighter: {
    url: 'wss://mainnet.zklighter.elliot.ai/stream',
    request: (type, { marketId }) => ({ type, channel: 'market_stats/' + marketId }),
    receive: (message, { marketId }) => amount(message?.channel === 'market_stats:' + marketId
      ? message.market_stats?.current_funding_rate : undefined) / 100,
    reply: message => message?.type === 'ping' ? { type: 'pong' } : undefined,
  },
  tradexyz: {
    url: 'wss://api.hyperliquid.xyz/ws',
    request: (method, { symbol }) => assetContext(method, symbol),
    receive: (message, { symbol }) => amount(contextFor(message, symbol)?.funding),
    keepalive: { method: 'ping' },
  },
  ondo: {
    url: 'wss://api.ondoperps.xyz/ws',
    request: (op, { symbol }) => ({ op, channel: 'fundingRatesPerps', markets: [symbol] }),
    receive(message, { symbol }) {
      if (message?.channel !== 'fundingRatesPerps' || message.type !== 'update' || !Array.isArray(message.data)) return;
      return amount(message.data.find(row => row.market === symbol)?.rate);
    },
  },
  risex: {
    url: 'wss://ws.rise.trade/ws',
    request: (method, { marketId }) => ({ method, params: { channel: 'expected_funding_rate', market_ids: [Number(marketId)] } }),
    receive(message, { marketId }) {
      if (message?.channel !== 'expected_funding_rate' || message.type !== 'update' || !Array.isArray(message.data)) return;
      return amount(message.data.find(row => Number(row.market_id) === Number(marketId) && row.is_overdue !== 'true')?.estimated_rate);
    },
    period: market => market.periodMinutes,
  },
  reya: {
    url: 'wss://ws.reya.xyz/',
    request: (type, { symbol }) => ({ type, channel: reyaChannel(symbol) }),
    receive(message, { symbol }) {
      if (message?.channel !== reyaChannel(symbol)) return;
      const row = message.type === 'subscribed' ? message.contents : message.data;
      if (row?.symbol === symbol && row.status === 'TRADING') return amount(row.fundingRate) / 100;
    },
    keepalive: { type: 'ping' },
  },
  arcus: {
    url: 'wss://api.arcus.xyz/v1/ws',
    request: (type, { symbol }) => ({ type, channel: 'predictedFunding', id: symbol }),
    receive(message, { symbol }) {
      if (message?.channel !== 'predictedFunding') return;
      const row = message.contents ?? message.data;
      if (row?.market === symbol) return amount(row.rate1h);
    },
  },
  qfex: {
    url: 'wss://mds.qfex.com',
    request: (type, { symbol }) => ({ type, channels: ['funding'], symbols: [symbol] }),
    receive: (message, { symbol }) => qfexFundingRate(message, symbol),
  },
  txflow: {
    url: 'wss://rpc.txflow.com/ws',
    request: (method, { marketId }) => ({ ...assetContext(method, String(marketId)), type: 'activeAssetCtx' }),
    receive(message, { marketId }) {
      const ctx = contextFor(message, String(marketId));
      const periodMinutes = (amount(ctx?.nextFundingTime) - amount(ctx?.prevFundingTime)) / 60_000;
      return { rate: amount(ctx?.funding) / 100, periodMinutes };
    },
    keepalive: { method: 'ping' },
  },
  bullet: {
    url: 'wss://tradingapi.bullet.xyz/ws',
    request: (method, { symbol }, id) => ({ method: method.toUpperCase(), params: [symbol + '@markPrice'], id }),
    receive: (message, { symbol }) => amount(message?.e === 'markPriceUpdate' && message.s === symbol ? message.r : undefined),
  },
};

export function normalizeStreamRate(source, message, market) {
  const value = source.receive(message, market);
  const rate = typeof value === 'number' ? value : value?.rate;
  const periodMinutes = value?.periodMinutes ?? (source.period ? source.period(market) : 60);
  if (Number.isFinite(rate) && Number.isFinite(periodMinutes) && periodMinutes > 0) return { rate, periodMinutes };
}
