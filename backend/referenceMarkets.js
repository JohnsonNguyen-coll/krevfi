// Venue tickers for the same reference exposure. ETFs, tokenized spot
// assets and alternate index contracts are deliberately absent.
const contracts = {
  US500: { qfex: 'US500', tradexyz: 'SP500', lighter: 'US500', ondo: 'US500' },
  US100: { qfex: 'US100', lighter: 'US100', ondo: 'US100' },
  GOLD: { qfex: 'GOLD', tradexyz: 'GOLD', lighter: 'XAU', ondo: 'XAU' },
  SILVER: { qfex: 'SILVER', tradexyz: 'SILVER', lighter: 'XAG', ondo: 'XAG' },
  WTI: { qfex: 'CL', tradexyz: 'CL', lighter: 'WTI', ondo: 'WTI' },
};

export function referenceAssetTicker(venue, id) {
  return Object.hasOwn(contracts, id) ? contracts[id][venue] : id;
}

export function referenceAssetId(venue, ticker) {
  return Object.keys(contracts).find(id => contracts[id][venue] === ticker) ?? ticker;
}

export function referenceAssetsFor(venue) {
  return Object.keys(contracts).filter(id => Object.hasOwn(contracts[id], venue));
}

export function qfexProductCategory(id) {
  if (!Object.hasOwn(contracts, id)) return 'EQUITY';
  return id === 'US500' || id === 'US100' ? 'INDEX' : 'COMMODITY';
}
