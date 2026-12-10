import { assetInfo, venues } from '../markets.js';

export function Asset({ id, full = false }) {
  const asset = assetInfo(id);
  return <span className="asset">
    {asset.logo && <img src={asset.logo} alt="" width="24" height="24"
      onError={event => event.currentTarget.hidden = true} />}
    <span className="asset-symbol">{asset.id}</span>
    {full && <span className="asset-name">{asset.name}</span>}
  </span>;
}

export function Venue({ id }) {
  const venue = venues.find(row => row.id === id);
  return <span className="venue-name">{venue?.logo && <img src={venue.logo} alt="" width="16" height="16" />}{venue?.name ?? id}</span>;
}
