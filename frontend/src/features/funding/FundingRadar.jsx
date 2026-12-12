import { useId, useRef, useState } from 'react';
import { Asset, Venue } from '../../components/MarketIdentity.jsx';
import { compareFunding, day, fundingAssets, fundingVenues, localInput, money, percent, presetRanges, valueTone } from '../../markets.js';
import { AssetSelect } from '../../components/AssetSelect.jsx';
import { VenueSelect } from '../../components/VenueSelect.jsx';
import { pageCount, Pagination } from '../../components/Pagination.jsx';
import { FundingEstimateForm, FundingNetDialog, FundingNetEstimate, netEstimate, radarPairKey, useRadarCosts } from './FundingNetEstimate.jsx';
import { FundingChartDialog } from './FundingChart.jsx';
import { CurrentFundingRates } from './CurrentFundingRates.jsx';
import { rollingRange, useFundingRates } from './useFundingRates.js';
import { useTrading } from '../trading/TradingSession.jsx';
import { useFundingScan } from './useFundingScan.js';

const pageSize = 10;
const featuredAssets = new Map(fundingAssets.map(asset => [asset.id, asset]));

export function FundingRadar({ active, create, asset, setAsset, marketCatalog }) {
  const { config } = useTrading();
  const [period, setPeriod] = useState('7D');
  const [range, setRange] = useState(null);
  const [currentRates, setCurrentRates] = useState(false);
  const [currentAsset, setCurrentAsset] = useState(null);
  const [scanRefresh, setScanRefresh] = useState(0);
  const [manual, setManual] = useState(null);
  const [venue, setVenue] = useState('');
  const [formError, setFormError] = useState('');
  const [chartPair, setChartPair] = useState(null);
  const [netPair, setNetPair] = useState(null);
  const [page, setPage] = useState(0);
  const [estimate, setEstimate] = useState({ capital: 1000, hours: 168, slippageBps: 25, revision: 0 });
  const [estimateOpen, setEstimateOpen] = useState(false);
  const estimatePanel = useId();
  const estimateToggle = useRef(null);
  const [feeOverrides, setFeeOverrides] = useState({});

  const days = period === 'Custom' ? null : presetRanges.find(option => option.label === period).days;
  const filteredAsset = currentRates ? currentAsset ?? (asset || fundingAssets[0].id) : asset;
  const radarAssets = new Map(featuredAssets);
  for (const [id, market] of marketCatalog) {
    if (market.fundingRadar) radarAssets.set(id, market);
  }
  const allAssets = !currentRates && !asset;
  const ready = active && Boolean(days || range);
  const single = useFundingRates({
    active: ready && !allAssets, asset: filteredAsset, current: currentRates, days, start: range?.start, end: range?.end,
  });
  const scan = useFundingScan({ active: ready && allAssets, days, start: range?.start, end: range?.end, refresh: scanRefresh });
  const result = allAssets ? scan : single.data;
  const error = allAssets ? scan?.error : single.error;
  const displayedRange = result && !currentRates ? result : range ?? rollingRange(days ?? 7);

  function chooseRange(option) {
    setPage(0);
    setPeriod(option.label);
    setFormError('');
    setRange(null);
    setChartPair(null);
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
    setChartPair(null);
    setRange({ start, end });
  }

  const fundingPairs = result && !currentRates ? compareFunding(result.series, result.start, result.end)
    .filter(row => !venue || row.long.venue === venue || row.short.venue === venue) : [];
  const assetsByVenue = config?.assetsByVenue;
  const candidates = assetsByVenue ? fundingPairs.filter(({ asset, long, short }) =>
    assetsByVenue[long.venue]?.includes(asset) && assetsByVenue[short.venue]?.includes(asset)) : [];
  const rowKey = radarPairKey;
  const chartRow = candidates.find(row => rowKey(row) === chartPair);
  const { data: chartData, error: chartError } = useFundingRates({
    active: active && allAssets && Boolean(chartRow), asset: chartRow?.asset,
    current: false, start: result?.start, end: result?.end,
  });
  const chartMarket = allAssets && chartRow && chartData
    ? compareFunding(chartData.series, chartData.start, chartData.end).find(row => rowKey(row) === chartPair)
    : allAssets ? null : chartRow;
  const historyReady = !allAssets || scan?.complete || Boolean(error);
  const costs = useRadarCosts(active && !currentRates && historyReady, candidates, estimate);
  const rows = costs ? candidates.filter(row => costs.get(rowKey(row))?.legs?.length === 2) : [];
  const scenario = result ? { ...estimate, historyMs: result.end - result.start } : null;
  const estimates = new Map(rows.map(row => {
    const key = rowKey(row);
    return [key, netEstimate(costs?.get(key), row, scenario, feeOverrides[key])];
  }));
  const ranked = [...rows].sort((a, b) => {
    const first = estimates.get(rowKey(a))?.net;
    const second = estimates.get(rowKey(b))?.net;
    if (first == null) return second == null ? 0 : 1;
    if (second == null) return -1;
    return second - first;
  });
  const netRow = rows.find(row => rowKey(row) === netPair);
  const netBreakdown = netRow && estimates.get(netPair);
  const current = Math.min(page, pageCount(rows.length, pageSize) - 1);
  const visible = ranked.slice(current * pageSize, (current + 1) * pageSize);
  const emptyMessage = !config ? 'Checking supported trading markets…'
    : !assetsByVenue ? 'Trading market availability could not be loaded.'
    : !historyReady || !result ? error || 'Loading funding history…'
    : !fundingPairs.length ? 'No comparable pair with complete funding history for this selection.'
    : !candidates.length ? 'No pair in this selection supports trading on both venues.'
    : !costs ? 'Checking live order books…'
    : [...costs.values()].some(cost => cost.code === 'size_unavailable')
      ? 'No pair passed the live order-book check at this size and slippage. Adjust the estimate or refresh.'
      : 'No pair has both live order books available. Refresh to try again.';

  function refreshResults() {
    setScanRefresh(value => value + 1);
    setEstimate(previous => ({ ...previous, revision: previous.revision + 1 }));
    setPage(0);
    setChartPair(null);
    setNetPair(null);
  }

  return <>
    <section className="app-title"><div><p className="eyebrow">Funding arbitrage</p><h1>Funding Radar</h1>
      <p>Compare funding across venues. Select an asset to see its rates and history.</p></div><button className="button" onClick={() => create()}>Create Bot</button></section>
    <section className="terminal-panel">
      <div className="radar-views" role="group" aria-label="Funding view">
        <button type="button" aria-pressed={!currentRates} onClick={() => {
          setCurrentRates(false);
          if (!fundingVenues.some(option => option.id === venue)) setVenue('');
        }}>Historical APR</button>
        <button type="button" aria-pressed={currentRates} onClick={() => { setCurrentRates(true); setChartPair(null); }}>Current rates</button>
      </div>
      <div className="toolbar radar-controls">
        {!currentRates && <div className="periods" aria-label="Funding date range">
          {presetRanges.map(option => <button key={option.label} className="chip" aria-pressed={period === option.label} onClick={() => chooseRange(option)}>{option.label}</button>)}
          <button className="chip" aria-pressed={period === 'Custom'} onClick={() => {
            const { start, end } = displayedRange;
            setManual({ start: localInput(start), end: localInput(end) });
            setRange({ start, end });
            setPeriod('Custom');
            setPage(0);
            setChartPair(null);
          }}>Custom</button>
        </div>}
        <div className="radar-filters" role="group" aria-label="Market filters">
          <VenueSelect filter availableVenues={currentRates ? undefined : fundingVenues} value={venue} onChange={value => { setVenue(value); setPage(0); setChartPair(null); }} />
          <AssetSelect marketCatalog={radarAssets} value={filteredAsset} includeAll={!currentRates} allLabel="Featured assets"
            onChange={value => {
              if (currentRates) setCurrentAsset(value);
              else setAsset(value);
              setPage(0);
              setChartPair(null);
            }} />
        </div>
        {!currentRates && <button type="button" ref={estimateToggle} className="button compact radar-estimate-toggle"
          aria-expanded={estimateOpen} aria-controls={estimatePanel} onClick={() => setEstimateOpen(value => !value)}>
          Estimate profit <span className="select-caret" aria-hidden="true" />
        </button>}
      </div>
      {currentRates ? <CurrentFundingRates result={result} error={error} asset={filteredAsset} venue={venue} marketCatalog={marketCatalog} /> : <>
        {period === 'Custom' && <form className="custom-range" onSubmit={applyRange}>
          {['start', 'end'].map(key => <label className="form-field" key={key}><span>{key === 'start' ? 'From' : 'To'} · local time</span>
            <input type="datetime-local" required value={manual[key]} onChange={event => setManual({ ...manual, [key]: event.target.value })} /></label>)}
          <button className="button secondary compact" type="submit">Apply range</button>
          {formError && <span role="alert" className="inline-notice">{formError}</span>}
        </form>}
        <div id={estimatePanel} hidden={!estimateOpen}>
          <FundingEstimateForm initial={estimate} onEstimate={values => {
            setEstimate(previous => ({ ...values, revision: previous.revision + 1 }));
            setPage(0);
            setEstimateOpen(false);
            estimateToggle.current?.focus();
          }} />
        </div>
        {(allAssets && scan?.total != null || !!costs) && <div className="toolbar radar-results">
          {allAssets && scan?.total != null && <p className="table-meta">{scan.scanned} of {scan.total} featured assets checked{costs ? ' · ' + rows.length + ' pairs passed the order-book check' : ''}</p>}
          {historyReady && <button type="button" className="chip" onClick={refreshResults}>Refresh results</button>}
        </div>}
        {result?.decibelPending && <p className="table-meta" role="status">Syncing Decibel funding from Aptos…</p>}
        {rows.length > 0 ? <div className="table-scroll"><table className="radar-table">
          <thead><tr><th>Asset</th><th>Long venue</th><th>Long funding</th><th>Short venue</th><th>Short funding</th><th>Funding gap</th><th>Historical APR</th><th aria-sort={costs ? 'descending' : undefined}>Est. net profit</th>
            <th>Max size / leg</th><th>Action</th></tr></thead>
          <tbody>{visible.map(row => <tr key={rowKey(row)}><td><Asset id={row.asset} data={marketCatalog.get(row.asset)} full /></td>
            <td title={row.long.symbol}><Venue id={row.long.venue} /></td><td className={'number ' + valueTone(row.long.total)}>{percent(row.long.total, 4)}</td>
            <td title={row.short.symbol}><Venue id={row.short.venue} /></td><td className={'number ' + valueTone(row.short.total)}>{percent(row.short.total, 4)}</td>
            <td className={'number ' + valueTone(row.spread)}>{percent(row.spread, 4)}</td><td className={'number ' + valueTone(row.apr)}>{percent(row.apr)}</td>
            <td><FundingNetEstimate cost={costs?.get(rowKey(row))} scenario={scenario}
              estimate={estimates.get(rowKey(row))} pair={row} onOpen={() => setNetPair(rowKey(row))} /></td>
            <td className="number" title={scenario ? 'Snapshot limit across all four fills at ' + scenario.slippageBps + ' bps' : undefined}>
              {costs?.get(rowKey(row))?.maxSize ? money(costs.get(rowKey(row)).maxSize.usdPerLeg) : '—'}
            </td>
            <td><button className="chip" onClick={() => setChartPair(rowKey(row))}>Chart</button> <button className="chip" onClick={() => create(row, estimate)}>Create Bot</button></td></tr>)}</tbody>
        </table></div> : <p className="notice" role="status">{emptyMessage}</p>}
        <Pagination page={current} size={pageSize} total={rows.length} label="Funding pairs"
          setPage={next => { setPage(next); setChartPair(null); }} />
        {active && netBreakdown && <FundingNetDialog pair={netRow} cost={costs.get(netPair)} scenario={scenario}
          estimate={netBreakdown} feeOverrides={feeOverrides[netPair]} onClose={() => setNetPair(null)}
          onFeeChange={(id, value) => setFeeOverrides(previous => ({
            ...previous, [netPair]: { ...previous[netPair], [id]: value },
          }))} />}
        {active && chartRow && <FundingChartDialog pair={chartRow} row={chartMarket}
          start={displayedRange.start} end={displayedRange.end} onClose={() => setChartPair(null)}
          error={chartError || (chartData && 'This pair’s detailed history is unavailable for the selected range.')} />}
        {rows.length > 0 && error && <p className="notice" role="status">Refresh failed. Showing the last available results.</p>}
        <p className="panel-note">Historical APR is annualized on one leg’s notional. Results use historical funding and exclude trading costs. Reya and Decibel accrued funding are normalized by the price near the start of each hour.</p>
      </>}
    </section>
  </>;
}
