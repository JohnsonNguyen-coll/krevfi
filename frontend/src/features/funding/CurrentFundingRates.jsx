import { Asset, Venue } from '../../components/MarketIdentity.jsx';
import { percent, valueTone } from '../../markets.js';

export function CurrentFundingRates({ result, error, asset, venue, marketCatalog }) {
  const rates = result?.rates.filter(rate => !venue || rate.venue === venue) ?? [];

  return <>
    <p className="table-meta">{result?.checkedAt
      ? 'Last snapshot ' + new Date(result.checkedAt).toLocaleTimeString()
      : 'Current funding'} · Snapshot refresh every 30 seconds</p>
    {rates.length > 0 ? <div className="table-scroll"><table className="radar-table current-rates">
      <thead><tr><th>Asset</th><th>Venue</th><th>Funding rate</th><th><span className="rate-prefix">Rate </span>Period</th><th>Feed</th></tr></thead>
      <tbody>{rates.map(row => <tr key={row.venue}>
        <td><Asset id={asset} data={marketCatalog.get(asset)} full /></td>
        <td><Venue id={row.venue} /></td>
        <td className={'number ' + valueTone(row.rate)}>{percent(row.rate, 6)}</td>
        <td>{row.periodMinutes % 60 === 0 ? (row.periodMinutes / 60) + 'h' : row.periodMinutes + ' min'}</td>
        <td>{row.live ? 'Live' : '30s'}</td>
      </tr>)}</tbody>
    </table></div> : <p className="notice" role="status">{error || (result
      ? 'No current funding rate available for this selection.' : 'Fetching current funding…')}</p>}
    {rates.length > 0 && error && <p className="notice" role="status">Snapshot refresh failed. Showing available rates.</p>}
    <p className="panel-note">Rates can change before settlement. Positive rates mean longs pay shorts.</p>
  </>;
}
