import brands from './brands.json' with { type: 'json' };

export const venues = [
  ['lighter', 'Lighter'], ['tradexyz', 'TradeXYZ'], ['ondo', 'Ondo'], ['risex', 'RISEx'],
  ['reya', 'Reya'], ['arcus', 'Arcus'], ['qfex', 'QFEX'], ['txflow', 'TxFlow'],
  ['decibel', 'Decibel'], ['bullet', 'Bullet'],
].map(([id, name]) => ({ id, name, logo: brands[id]?.file }));

export const fundingVenues = venues.filter(venue => venue.id !== 'txflow');

export const venueName = id => venues.find(venue => venue.id === id)?.name ?? id;

export const assets = [
  { id: 'BTC', name: 'Bitcoin', coin: 'bitcoin' },
  { id: 'ETH', name: 'Ethereum', coin: 'ethereum' },
  { id: 'SOL', name: 'Solana', coin: 'solana' },
  { id: 'NVDA', name: 'NVIDIA' },
  { id: 'TSLA', name: 'Tesla' },
  { id: 'AAPL', name: 'Apple' },
  { id: 'MSFT', name: 'Microsoft' },
  { id: 'US500', name: 'S&P 500' },
  { id: 'US100', name: 'Nasdaq-100' },
  { id: 'GOLD', name: 'Gold' },
  { id: 'SILVER', name: 'Silver' },
  { id: 'WTI', name: 'WTI Crude Oil' },
].map(asset => ({ ...asset, logo: brands[asset.id]?.file }));

export const fundingAssets = assets.filter(({ id }) => ['BTC', 'ETH', 'SOL', 'NVDA', 'TSLA', 'AAPL'].includes(id));

export const assetInfo = id => {
  const brand = brands[id];
  return {
    id, name: brand?.name ?? id,
    ...assets.find(asset => asset.id === id),
    logo: brand?.file,
    companyLogo: brand?.companyLogo ?? brand?.source?.startsWith('https://images.financialmodelingprep.com/'),
  };
};

export const phaseTwo = ['Market Making', 'Yield', 'Rewards'];
export const presetRanges = [{ label: '24H', days: 1 }, { label: '3D', days: 3 }, { label: '7D', days: 7 }, { label: '30D', days: 30 }];
export const day = 86_400_000;
export const platformRate = 0.0003;
export const money = value => new Intl.NumberFormat('en-US', {
  style: 'currency', currency: 'USD', maximumFractionDigits: 2,
}).format(value);
export const percent = (rate, digits = 2) => new Intl.NumberFormat('en-US', {
  style: 'percent', maximumFractionDigits: digits, minimumFractionDigits: digits, signDisplay: 'exceptZero',
}).format(rate);
export const valueTone = value => value > 0 ? 'positive' : value < 0 ? 'negative' : '';
export function localInput(ms) {
  const date = new Date(ms);
  return new Date(ms - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}

export function compareFunding(series, start, end) {
  const count = new Set(series.map(row => row.venue)).size;
  if (count < 2 || end <= start) return [];
  const byAsset = Map.groupBy(series.filter(row => row.coverage === 'complete'), row => row.asset);
  return [...byAsset.entries()].flatMap(([asset, group]) => {
    const markets = group.map(market => {
      const events = market.events?.filter(event => event.time >= start && event.time < end) ?? [];
      return {
        ...market,
        total: market.settledTotal ?? events.reduce((sum, event) => sum + event.rate, 0),
        absoluteTotal: market.absoluteSettledTotal ?? events.reduce((sum, event) => sum + Math.abs(event.rate), 0),
      };
    }).sort((a, b) => a.total - b.total);
    return markets.flatMap((long, index) => markets.slice(index + 1)
      .filter(short => short.venue !== long.venue)
      .map(short => ({
        asset, long, short, spread: short.total - long.total,
        apr: (short.total - long.total) * 365 * day / (end - start),
      })));
  }).sort((a, b) => b.apr - a.apr);
}

export function estimatePlatformFee(size) {
  const notional = Number(size);
  return Number.isFinite(notional) && notional > 0 ? notional * (4 * platformRate) : null;
}
