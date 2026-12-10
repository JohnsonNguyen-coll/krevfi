import React, { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { PrivyProvider, usePrivy } from '@privy-io/react-auth';
import { toSolanaWalletConnectors } from '@privy-io/react-auth/solana';
import { Asset, Landing, Venue } from './preview.jsx';
import { assets, compareFunding, day, estimatePlatformFee, localInput, money, percent, phaseTwo, presetRanges, venueName, venues } from './markets.js';
import './styles.css';

const appId = import.meta.env.VITE_PRIVY_APP_ID?.trim();
const authConfig = {
  loginMethods: ['email', 'wallet'],
  appearance: { theme: 'dark', accentColor: '#ffad78', walletChainType: 'ethereum-and-solana' },
  externalWallets: { solana: { connectors: toSolanaWalletConnectors() } },
};

function Account() {
  const { ready, authenticated, login, logout, user } = usePrivy();
  const address = user?.wallet?.address;
  const label = user?.email?.address ?? (address ? address.slice(0, 6) + '…' + address.slice(-4) : 'Account');
  return authenticated
    ? <details className="account-menu"><summary>{label}</summary><button className="button secondary compact" onClick={logout}>Sign out</button></details>
    : <button className="button secondary compact" disabled={!ready} onClick={login}>Sign in</button>;
}

function AppHeader({ screen }) {
  return <header className="topbar"><div className="topbar-inner with-app-nav">
    <a className="wordmark" href="/">KREVFI<span>.</span></a>
    <nav className="app-nav" aria-label="App navigation">
      {[['radar', 'Funding Radar'], ['trade', 'Pair Trade'], ['positions', 'Positions']].map(([id, name]) =>
        <a href={'#' + id} key={id} aria-current={screen === id ? 'page' : undefined}>{name}</a>)}
      <details><summary>More</summary><div className="more-menu">{phaseTwo.map(name =>
        <span key={name}>{name}<small>Coming soon</small></span>)}</div></details>
    </nav>
    {appId ? <Account /> : <button className="button secondary compact" disabled title="Add a Privy app ID to enable sign-in">Sign in</button>}
  </div></header>;
}

function FundingChart({ row, start, end }) {
  const points = [row.long, row.short].map(market => {
    let cumulative = 0;
    const values = [[start, 0], ...market.events.map(event => [event.time, cumulative += event.rate])];
    return [...values, [end, cumulative]];
  });
  const values = points.flat().map(([, value]) => value);
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = max - min || 1;
  const path = rows => rows.map(([time, value], index) =>
    (index ? 'L' : 'M') + ((time - start) / (end - start) * 700) + ' ' + (116 - (value - min) / span * 98)).join(' ');
  return <section className="real-chart">
    <div className="chart-legend"><span>{venueName(row.short.venue)} cumulative</span><span>{venueName(row.long.venue)} cumulative</span></div>
    <svg viewBox="0 0 700 128" role="img" aria-label="Cumulative settled funding for the selected pair">
      <path d="M0 20H700 M0 52H700 M0 84H700 M0 116H700" stroke="#393034" fill="none" />
      <path d={path(points[0])} stroke="#909cb4" fill="none" strokeWidth="2" />
      <path d={path(points[1])} stroke="#ffad78" fill="none" strokeWidth="2" />
    </svg>
  </section>;
}

function Radar({ create, asset, setAsset }) {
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
    setRange({ start, end });
  }

  const rows = result ? compareFunding(result.series, range.start, range.end)
    .filter(row => !venue || row.long.venue === venue || row.short.venue === venue) : [];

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
        <select aria-label="Filter by venue" value={venue} onChange={event => setVenue(event.target.value)}>
          <option value="">All venues</option>{venues.map(row => <option key={row.id} value={row.id}>{row.name}</option>)}</select>
        <select className="search" aria-label="Choose an asset" value={asset} onChange={event => setAsset(event.target.value)}>
          {assets.map(row => <option key={row.id} value={row.id}>{row.id} · {row.name}</option>)}</select>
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
        <tbody>{rows.map(row => <tr key={row.long.venue + row.short.venue}><td><Asset id={row.asset} full /></td>
          <td><Venue id={row.long.venue} /></td><td className="number">{percent(row.long.total, 4)}</td>
          <td><Venue id={row.short.venue} /></td><td className="number">{percent(row.short.total, 4)}</td>
          <td className="number">{percent(row.spread, 4)}</td><td className="number positive">{percent(row.apr)}</td>
          <td><button className="chip" onClick={() => setChartRow(row)}>Chart</button> <button className="chip" onClick={() => create(row)}>Create Bot</button></td></tr>)}</tbody>
      </table></div> : <p className="notice" role="status">{error || (result ? 'No comparable pair with complete settlement data for this selection.' : 'Fetching settled funding…')}</p>}
      {chartRow && <FundingChart row={chartRow} start={range.start} end={range.end} />}
      <p className="panel-note">Historical APR is annualized on one leg’s notional. Results use settled funding and exclude trading costs.</p>
      {result && <details className="coverage"><summary>Venue coverage</summary><div>
        {result.series.map(row => <span key={row.venue}>{venueName(row.venue)} <small>{({
          unavailable: 'Feed not configured', error: 'Feed unavailable', empty: 'No settled funding',
          partial: 'Incomplete history', complete: 'Complete history',
        })[row.coverage]}</small></span>)}
      </div></details>}
    </section>
  </>;
}

function PairTrade({ draft, update }) {
  const { long, short, asset, size, spread } = draft;
  const fee = estimatePlatformFee(size);
  const funding = fee != null && Number.isFinite(spread) ? Number(size) * spread : null;
  const compatible = long && short && long !== short && (draft.pairKey === long + ':' + short + ':' + asset);
  return <>
    <section className="app-title"><div><p className="eyebrow">Funding arbitrage</p><h1>Create Bot</h1>
      <p>Configure both legs and review trading costs.</p></div></section>
    <section className="terminal-panel">
      <div className="toolbar">
        <label className="form-field"><span>Asset</span><select value={asset} onChange={event => update({ asset: event.target.value })}>
          {assets.map(row => <option key={row.id} value={row.id}>{row.id} · {row.name}</option>)}</select></label>
        <label className="form-field"><span>Target USD per leg</span><input type="number" min="1" step="any" value={size}
          onChange={event => update({ size: event.target.value })} /></label>
      </div>
      <div className="pair-grid">
        {['long', 'short'].map(side => <section className="leg" key={side}>
          <div className="leg-title"><strong>{side === 'long' ? 'Long' : 'Short'}</strong>{draft[side] && <Venue id={draft[side]} />}</div>
          <label className="form-field"><span>Venue</span><select value={draft[side]} onChange={event => update({ [side]: event.target.value })}>
            <option value="">Choose venue</option>{venues.map(row => <option key={row.id} value={row.id} disabled={row.id === draft[side === 'long' ? 'short' : 'long']}>{row.name}</option>)}
          </select></label>
          {draft[side] && <button className="button secondary compact" disabled>Trading connection unavailable</button>}
        </section>)}
      </div>
      <div className="trade-summary">
        <dl>
          <div><dt>Krevfi rate on filled volume</dt><dd>0.03%</dd></div>
          <div><dt>Krevfi fee, open + close</dt><dd>{fee == null ? '—' : money(fee)}</dd></div>
          <div><dt>Exchange fees and slippage</dt><dd>Unavailable</dd></div>
          {compatible && funding !== null && <div><dt>Funding over the selected past window</dt><dd>{money(funding)}</dd></div>}
        </dl>
        <div className="trade-actions"><button className="button" disabled>Open pair</button>
          <p>{compatible ? 'Live execution is unavailable in this build.' : 'Select a comparable pair in Funding Radar to carry its funding history here.'}</p></div>
      </div>
    </section>
  </>;
}

function getScreen() {
  const screen = window.location.hash.slice(1);
  return screen === 'trade' || screen === 'positions' ? screen : 'radar';
}

function Terminal() {
  const [screen, setScreen] = useState(getScreen);
  const [asset, setAsset] = useState('NVDA');
  const [draft, setDraft] = useState({ asset: 'NVDA', long: '', short: '', size: '400' });
  useEffect(() => {
    const navigate = () => setScreen(getScreen());
    window.addEventListener('hashchange', navigate);
    return () => window.removeEventListener('hashchange', navigate);
  }, []);
  function create(row) {
    setDraft(previous => row ? {
      ...previous, asset: row.asset, long: row.long.venue, short: row.short.venue, spread: row.spread,
      pairKey: row.long.venue + ':' + row.short.venue + ':' + row.asset,
    } : { ...previous, asset, long: '', short: '', spread: null, pairKey: null });
    window.location.hash = 'trade';
  }
  return <><AppHeader screen={screen} /><main className="container app-shell">
    <div hidden={screen !== 'radar'}><Radar create={create} asset={asset} setAsset={setAsset} /></div>
    {screen === 'trade' && <PairTrade draft={draft} update={changes => setDraft(current => ({ ...current, ...changes }))} />}
    {screen === 'positions' && <><section className="app-title"><div><p className="eyebrow">Funding arbitrage</p><h1>Positions</h1>
      <p>Track both legs of each position.</p></div><button className="button" onClick={() => create()}>Create Bot</button></section>
      <section className="terminal-panel"><p className="notice">Live position tracking is unavailable in this build.</p></section></>}
  </main></>;
}

const isApp = /^\/app\/?$/.test(window.location.pathname);
createRoot(document.getElementById('root')).render(isApp
  ? (appId ? <PrivyProvider appId={appId} config={authConfig}><Terminal /></PrivyProvider> : <Terminal />)
  : <Landing />);
