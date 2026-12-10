import { useEffect, useState } from 'react';
import { Asset, Venue } from '../../components/MarketIdentity.jsx';
import { compareFunding, day, localInput, percent, presetRanges, valueTone } from '../../markets.js';
import { AssetSelect } from '../../components/AssetSelect.jsx';
import { VenueSelect } from '../../components/VenueSelect.jsx';
import { pageCount, Pagination } from '../../components/Pagination.jsx';
import { FundingChart } from './FundingChart.jsx';

const pageSize = 10;

export function FundingRadar({ create, asset, setAsset, marketCatalog }) {
  const [period, setPeriod] = useState('7D');
  const [range, setRange] = useState(() => {
    const end = Math.floor(Date.now() / 60_000) * 60_000;
    return { start: end - 7 * day, end };
  });
  const [manual, setManual] = useState(null);
  const [venue, setVenue] = useState('');
  const [result, setResult] = useState(null);
  const [error, setError] = useState('');
  const [formError, setFormError] = useState('');
  const [chartRow, setChartRow] = useState(null);
  const [page, setPage] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    setResult(null);
    setChartRow(null);
    setError('');
    const query = new URLSearchParams({
      asset, start: new Date(range.start).toISOString(), end: new Date(range.end).toISOString(),
    });
    fetch('/api/funding?' + query, { signal: controller.signal })
      .then(async response => {
        if (!response.headers.get('content-type')?.includes('application/json')) throw new Error('Funding API is unavailable.');
        const data = await response.json();
        if (!response.ok) throw new Error(data.error);
        return data;
      })
      .then(setResult)
      .catch(failure => { if (failure.name !== 'AbortError') setError(failure.message); });
    return () => controller.abort();
  }, [asset, range]);

  function chooseRange(option) {
    setPage(0);
    setPeriod(option.label);
    setFormError('');
    const end = Math.floor(Date.now() / 60_000) * 60_000;
    setRange({ start: end - option.days * day, end });
  }

  function applyRange(event) {
    event.preventDefault();
    const start = Date.parse(manual.start);
    const end = Date.parse(manual.end);
    if (!Number.isFinite(start) || !Number.isFinite(end) || start >= end || end > Date.now() || end - start > 30 * day) {
      setFormError('Choose a past range of up to 30 days. The start must be before the end.');
      return;
    }
    setFormError('');
    setPage(0);
    setRange({ start, end });
  }

  const currentResult = result?.asset === asset && result.start === range.start && result.end === range.end ? result : null;
  const rows = currentResult ? compareFunding(currentResult.series, range.start, range.end)
    .filter(row => !venue || row.long.venue === venue || row.short.venue === venue) : [];
  const current = Math.min(page, pageCount(rows.length, pageSize) - 1);
  const visible = rows.slice(current * pageSize, (current + 1) * pageSize);

  return <>
    <section className="app-title"><div><p className="eyebrow">Funding arbitrage</p><h1>Funding Radar</h1>
      <p>Compare settled funding over the period you choose.</p></div><button className="button" onClick={() => create()}>Create Bot</button></section>
    <section className="terminal-panel">
      <div className="toolbar">
        <div className="periods" aria-label="Funding date range">
          {presetRanges.map(option => <button key={option.label} className="chip" aria-pressed={period === option.label} onClick={() => chooseRange(option)}>{option.label}</button>)}
          <button className="chip" aria-pressed={period === 'Custom'} onClick={() => {
            setManual({ start: localInput(range.start), end: localInput(range.end) }); setPeriod('Custom');
          }}>Custom</button>
        </div>
        <VenueSelect filter value={venue} onChange={value => { setVenue(value); setPage(0); setChartRow(null); }} />
        <AssetSelect className="radar-asset" marketCatalog={marketCatalog} value={asset}
          onChange={value => { setAsset(value); setPage(0); }} />
      </div>
      {period === 'Custom' && <form className="custom-range" onSubmit={applyRange}>
        {['start', 'end'].map(key => <label className="form-field" key={key}><span>{key === 'start' ? 'From' : 'To'} · local time</span>
          <input type="datetime-local" required value={manual[key]} onChange={event => setManual({ ...manual, [key]: event.target.value })} /></label>)}
        <button className="button secondary compact" type="submit">Apply range</button>
        {formError && <span role="alert" className="inline-notice">{formError}</span>}
      </form>}
      <p className="table-meta">{new Date(range.start).toLocaleString()} – {new Date(range.end).toLocaleString()}</p>
      {rows.length > 0 ? <div className="table-scroll"><table className="radar-table">
        <thead><tr><th>Asset</th><th>Long venue</th><th>Long funding</th><th>Short venue</th><th>Short funding</th><th>Funding gap</th><th>Historical APR</th><th>Action</th></tr></thead>
        <tbody>{visible.map(row => <tr key={row.long.venue + row.short.venue}><td><Asset id={row.asset} data={marketCatalog.get(row.asset)} full /></td>
          <td title={row.long.symbol}><Venue id={row.long.venue} /></td><td className={'number ' + valueTone(row.long.total)}>{percent(row.long.total, 4)}</td>
          <td title={row.short.symbol}><Venue id={row.short.venue} /></td><td className={'number ' + valueTone(row.short.total)}>{percent(row.short.total, 4)}</td>
          <td className={'number ' + valueTone(row.spread)}>{percent(row.spread, 4)}</td><td className={'number ' + valueTone(row.apr)}>{percent(row.apr)}</td>
          <td><button className="chip" onClick={() => setChartRow(row)}>Chart</button> <button className="chip" onClick={() => create(row)}>Create Bot</button></td></tr>)}</tbody>
      </table></div> : <p className="notice" role="status">{error || (currentResult ? 'No comparable pair with complete settlement data for this selection.' : 'Fetching settled funding…')}</p>}
      <Pagination page={current} size={pageSize} total={rows.length} label="Funding pairs"
        setPage={next => { setPage(next); setChartRow(null); }} />
      {chartRow && <FundingChart row={chartRow} start={range.start} end={range.end} />}
      <p className="panel-note">Historical APR is annualized on one leg’s notional. Results use settled funding and exclude trading costs.</p>
      {currentResult && <details className="coverage"><summary>Venue coverage</summary><div>
        {currentResult.series.filter(row => !venue || row.venue === venue).map(row => <span key={row.venue}><Venue id={row.venue} /> <small>{({
          unavailable: 'Feed not configured', error: 'Feed unavailable', empty: 'No settled funding',
          partial: 'Incomplete history', complete: 'Complete history', 'no-market': 'No matching market',
          'history-required': 'No verified settlement history',
        })[row.coverage]}{row.current && Number.isFinite(row.current.time) && Date.now() - row.current.time < 180_000
          ? ' · Current ' + percent(row.current.rate, 4) + ' / ' + row.current.periodMinutes + ' min' : ''}</small></span>)}
      </div></details>}
    </section>
  </>;
}
