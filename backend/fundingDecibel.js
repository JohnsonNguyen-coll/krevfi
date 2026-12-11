import { createHash } from 'node:crypto';

const decibelPackage = '0x50ead22afd6ffd9769e3b3d6e0e64a2a350d68e8b102c4e72e33d0b8cfdfdb06';
export const decibelPriceEvent = decibelPackage + '::price_management::PriceUpdateEvent';
const rateScale = 1_000_000;
const minutesPerDay = 1_440;
const maxEventAge = 120_000;

function namedObjectAddress(parent, seed) {
  return createHash('sha3-256')
    .update(Buffer.from(parent, 'hex'))
    .update(seed)
    .update(Buffer.from([0xfe]))
    .digest('hex');
}

const perpEngine = namedObjectAddress(decibelPackage.slice(2), Buffer.from('GlobalPerpEngine'));

export function decibelMarketAddress(assetId) {
  const name = Buffer.from(assetId + '/USD');
  // Supported asset IDs are at most 32 ASCII bytes. BCS encodes this Move
  // string's length in one ULEB128 byte.
  return namedObjectAddress(perpEngine, Buffer.concat([Buffer.from([name.length]), name]));
}

export function isFreshDecibelRate(rate, now = Date.now()) {
  return Number.isFinite(rate?.time) && rate.time >= now - maxEventAge && rate.time <= now + 5_000;
}

export function decodeDecibelFunding(pages, now = Date.now()) {
  const rates = new Map();
  for (const page of pages) {
    for (const transaction of page) {
      for (const event of transaction.events ?? []) {
        if (event.type !== decibelPriceEvent || event.data?.__variant__ !== 'V2') continue;
        const { funding, market } = event.data;
        const address = market?.inner;
        if (!/^0x[0-9a-f]{1,64}$/i.test(address ?? '') || !funding) continue;

        const time = Number(funding.outstanding_funding_timestamp_us) / 1000;
        const periodMinutes = Number(funding.funding_period_us) / 60_000_000;
        const dailyRate = /^-?\d+$/.test(funding.instant_daily_funding_rate ?? '')
          ? Number(funding.instant_daily_funding_rate) / rateScale : NaN;
        if (!isFreshDecibelRate({ time }, now)
            || !Number.isFinite(periodMinutes) || periodMinutes <= 0 || !Number.isFinite(dailyRate)) continue;

        const key = address.slice(2).toLowerCase().padStart(64, '0');
        if (time <= (rates.get(key)?.time ?? 0)) continue;
        rates.set(key, { rate: dailyRate * periodMinutes / minutesPerDay, periodMinutes, time });
      }
    }
  }
  return rates;
}
