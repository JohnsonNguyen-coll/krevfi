import { assetInfo, venues } from '../markets.js';

export function Asset({ id, data, full = false }) {
  const base = assetInfo(id);
  const asset = { ...base, ...data, name: data?.name ?? base.name, logo: base.logo ?? data?.logo };
  return <span className="asset">
    {asset.logo && <img key={asset.logo} src={asset.logo} className={base.companyLogo ? 'company-logo' : undefined}
      alt="" width="24" height="24" loading="lazy" decoding="async"
      onError={event => event.currentTarget.hidden = true} />}
    <span className="asset-symbol">{asset.id}</span>
    {full && asset.name && asset.name !== id && <span className="asset-name">{asset.name}</span>}
  </span>;
}

export function Venue({ id }) {
  const venue = venues.find(row => row.id === id);
  return <span className="venue-name">{venue?.logo && <img src={venue.logo} className={id === 'ondo' || id === 'arcus' ? 'venue-logo-on-light' : undefined}
    alt="" width="16" height="16" />}{venue?.name ?? id}</span>;
}
