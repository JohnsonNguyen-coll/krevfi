import { useEffect, useState } from 'react';
import { venueName } from '../../markets.js';
import { Asset, Venue } from '../../components/MarketIdentity.jsx';
import { pageCount, Pagination } from '../../components/Pagination.jsx';
import { OrderQuote } from './OrderQuote.jsx';
import { AutomaticBots } from './AutomaticBots.jsx';
import { TradingAccess, useTrading } from './TradingSession.jsx';

const statuses = {
  opening: ['Opening', 'pending'], closing: ['Closing', 'pending'], open: ['Hedged', 'positive'],
  needs_attention: ['Needs attention', 'negative'], closed: ['Closed'], no_fill: ['No fill'],
};

const isFinished = ({ status }) => status === 'closed' || status === 'no_fill';

function PositionCard({ position, marketCatalog }) {
  const { reload, request, config, applyPosition } = useTrading();
  const [quote, setQuote] = useState(null);
  const [cap, setCap] = useState('25');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const finished = isFinished(position);
  const [status, tone = ''] = statuses[position.status] ?? [position.status];

  const pending = position.status === 'opening' || position.status === 'closing';
  const attemptTime = position.attempt?.time;
  useEffect(() => {
    if (!pending || !attemptTime || busy) return;
    let timer;
    let stopped = false;

    async function reconcile() {
      if (document.visibilityState !== 'hidden') {
        try {
          const updated = await request('refresh', { id: position.id });
          if (stopped) return;
          applyPosition(updated);
          if (updated.status !== 'opening' && updated.status !== 'closing') return;
        } catch {
          // Keep retrying while Positions is open. Manual refresh shows errors.
        }
      }
      if (!stopped) timer = setTimeout(reconcile, 5_000);
    }

    timer = setTimeout(reconcile, Math.max(1_000, attemptTime + 12_000 - Date.now()));
    return () => { stopped = true; clearTimeout(timer); };
  }, [pending, attemptTime, busy, position.id, request, applyPosition]);

  const net = position.sizes?.reduce((total, size) => total + Number(size), 0);
  const followUp = position.attempt?.orders.find(order => order.followUp);
  const unsettled = position.attempt?.orders.some(order => order.status === 'unknown');

  async function run(route, data) {
    setBusy(true);
    setError('');
    setQuote(null);
    try {
      const result = await request(route, data);
      if (route === 'quote') setQuote(result);
      else applyPosition(result);
    } catch (failure) {
      setError(failure.message);
      if (route === 'execute') await reload().catch(() => {});
    } finally { setBusy(false); }
  }

  return <section className="terminal-panel position-card">
    <header className="position-head">
      <h3><Asset id={position.asset} data={marketCatalog.get(position.asset)} full /></h3>
      <p role="status" className={'position-status ' + tone}>{status}</p>
    </header>
    <div className="pair-grid position-legs">{position.legs.map((leg, index) => {
      const reported = position.attempt?.orders.find(order => order.venue === leg.venue && order.status === 'confirmed');
      const venueSize = position.sizes?.[index];
      const pairSize = position.closeCaps?.[index];
      const isLong = leg.side === 'buy';
      return <div className="position-leg" key={leg.venue}>
        <div className="position-leg-head">
          <strong><Venue id={leg.venue} /></strong>
          <span className={'trade-side ' + (isLong ? 'positive' : 'negative')}>{isLong ? 'Long' : 'Short'}</span>
        </div>
        <dl>
          <div><dt>{finished ? 'Last reported size' : 'Venue position size'}</dt>
            <dd>{venueSize == null ? '—' : <>{venueSize} {position.asset}</>}</dd></div>
          {pairSize != null && Math.abs(Number(venueSize)) > Number(pairSize) &&
            <div><dt>Remaining in this pair</dt><dd>{pairSize} {position.asset}</dd></div>}
          {reported?.size != null && <div><dt>Confirmed fill</dt><dd>{reported.size} {position.asset}</dd></div>}
        </dl>
      </div>;
    })}</div>
    {pending && unsettled && <p className="notice">Waiting for venue confirmation.</p>}
    {followUp?.status === 'confirmed' && <p className="notice">
      Wind Down follow-up on {venueName(followUp.venue)} filled {followUp.size} {position.asset}.
    </p>}
    {position.status === 'needs_attention' && position.attempt?.autoClose === 'skipped' &&
      <p className="notice">Wind Down paused when the remaining close could no longer be verified at the approved limit.</p>}
    {position.status === 'needs_attention' && <>
      {Number.isFinite(net) && net !== 0 && <p className="notice negative">
        Net exposure {net > 0 ? 'long' : 'short'} {Math.abs(net).toLocaleString('en-US', { maximumFractionDigits: 12 })} {position.asset}.
      </p>}
      <p className="notice">Wind Down reviews both venues and closes up to the size remaining in this pair.</p>
    </>}
    {!finished && <div className="position-actions">
      <button className="button secondary compact" disabled={busy} onClick={() => run('refresh', { id: position.id })}>Refresh status</button>
      {['open', 'needs_attention'].includes(position.status) && <form className="position-wind-down" onSubmit={event => {
        event.preventDefault();
        run('quote', { positionId: position.id, slippageBps: Number(cap) });
      }}>
        <label className="form-field"><span>Max slippage, bps</span><input type="number" min="1" max="200" required
          value={cap} onChange={event => { setCap(event.target.value); setQuote(null); }} /></label>
        <button className="button compact" disabled={busy}>Review Wind Down</button>
      </form>}
    </div>}
    {error && <p className="notice" role="alert">{error}</p>}
    {quote && <div className="position-quote"><OrderQuote quote={quote} busy={busy} enabled={config.enabled} network={config.network}
      confirm={() => run('execute', { id: quote.id })} /></div>}
  </section>;
}

export function Positions({ create, marketCatalog }) {
  const { account, config, authenticated, loadError } = useTrading();
  const [page, setPage] = useState(0);
  const [view, setView] = useState('active');
  const size = 6;
  const canView = config?.configured && authenticated;
  const active = account.positions.filter(position => !isFinished(position));
  const history = account.positions.filter(isFinished);
  const rows = view === 'active' ? active : history;
  const current = Math.min(page, pageCount(rows.length, size) - 1);
  return <>
    <section className="app-title positions-title"><div><p className="eyebrow">Funding arbitrage</p><h1>Positions</h1>
      <p>Monitor your paired positions and automatic bots.</p></div>
      <button className="button" onClick={create}>Create Bot</button>
    </section>
    {!canView ? <section className="terminal-panel positions-access">
      <div>
        <h2>Your positions</h2>
        {config?.configured && <p>Sign in to view your open pairs, trading history and bot schedules.</p>}
      </div>
      <TradingAccess />
    </section> : <>
      {loadError && <TradingAccess />}
      <AutomaticBots />
      <section className="positions-list" aria-labelledby="positions-list-title">
        <header className="positions-list-head">
          <h2 id="positions-list-title">Paired positions</h2>
          <div className="positions-views" role="group" aria-label="Position history">
            {[['active', 'Active', active.length], ['history', 'History', history.length]].map(([id, label, count]) =>
              <button type="button" key={id} aria-pressed={view === id} onClick={() => { setView(id); setPage(0); }}>
                {label} <small>{count}</small>
              </button>)}
          </div>
        </header>
        {rows.length ? rows.slice(current * size, (current + 1) * size)
          .map(position => <PositionCard key={position.id} position={position} marketCatalog={marketCatalog} />)
          : <div className="terminal-panel positions-empty">
            <p>{view === 'active' ? 'No active pairs.' : 'No closed or unfilled pairs.'}</p>
          </div>}
        <Pagination page={current} size={size} total={rows.length} setPage={setPage} label="Positions" />
      </section>
    </>}
  </>;
}
