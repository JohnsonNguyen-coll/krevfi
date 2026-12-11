import { useEffect, useState } from 'react';
import { venueName } from '../../markets.js';
import { Asset } from '../../components/MarketIdentity.jsx';
import { pageCount, Pagination } from '../../components/Pagination.jsx';
import { OrderQuote } from './OrderQuote.jsx';
import { AutomaticBots } from './AutomaticBots.jsx';
import { TradingAccess, useTrading } from './TradingSession.jsx';

const statuses = {
  opening: 'Opening · awaiting confirmation', closing: 'Closing · awaiting confirmation', open: 'Hedged',
  needs_attention: 'Needs attention · check both venues', closed: 'Pair closed', no_fill: 'No fill',
};

function PositionCard({ position, marketCatalog }) {
  const { reload, request, config, applyPosition } = useTrading();
  const [quote, setQuote] = useState(null);
  const [cap, setCap] = useState('25');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const finished = ['closed', 'no_fill'].includes(position.status);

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
    <div className="toolbar position-head"><h2><Asset id={position.asset} data={marketCatalog.get(position.asset)} full /></h2>
      <p role="status" className={position.status === 'open' ? 'positive' : position.status === 'needs_attention' ? 'negative' : ''}>{statuses[position.status]}</p></div>
    <div className="pair-grid">{position.legs.map((leg, index) => {
      const reported = position.attempt?.orders.find(order => order.venue === leg.venue && order.status === 'confirmed');
      return <div className="leg" key={leg.venue}>
        <strong>{venueName(leg.venue)} · {leg.side === 'buy' ? 'Long' : 'Short'}</strong>
        <p className="notice">{finished ? 'Last reported venue size' : 'Venue position size'} {position.sizes?.[index] ?? '—'}</p>
        {position.closeCaps?.[index] != null && Math.abs(Number(position.sizes?.[index])) > Number(position.closeCaps[index]) &&
          <p className="notice">Remaining in this pair {position.closeCaps[index]} {position.asset}</p>}
        {reported?.size != null && <p className="notice">Confirmed fill {reported.size} {position.asset}</p>}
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
    {!finished && <div className="toolbar">
      <button className="button secondary compact" disabled={busy} onClick={() => run('refresh', { id: position.id })}>Refresh status</button>
      {['open', 'needs_attention'].includes(position.status) && <form className="toolbar" onSubmit={event => {
        event.preventDefault();
        run('quote', { positionId: position.id, slippageBps: Number(cap) });
      }}>
        <label className="form-field"><span>Max slippage, bps</span><input type="number" min="1" max="200" required
          value={cap} onChange={event => { setCap(event.target.value); setQuote(null); }} /></label>
        <button className="button secondary compact" disabled={busy}>Review Wind Down</button>
      </form>}
    </div>}
    {error && <p className="notice" role="alert">{error}</p>}
    {quote && <OrderQuote quote={quote} busy={busy} enabled={config.enabled} network={config.network}
      confirm={() => run('execute', { id: quote.id })} />}
  </section>;
}

export function Positions({ create, marketCatalog }) {
  const { account, config, authenticated } = useTrading();
  const [page, setPage] = useState(0);
  const size = 6;
  const current = Math.min(page, pageCount(account.positions.length, size) - 1);
  return <>
    <section className="app-title"><div><p className="eyebrow">Funding arbitrage</p><h1>Positions</h1>
      <p>Track both legs of each position.</p></div><button className="button" onClick={create}>Create Bot</button></section>
    <TradingAccess />
    {config?.configured && authenticated && <AutomaticBots />}
    {config?.configured && authenticated && !account.positions.length && <p className="notice">No pairs submitted yet.</p>}
    {account.positions.slice(current * size, (current + 1) * size)
      .map(position => <PositionCard key={position.id} position={position} marketCatalog={marketCatalog} />)}
    <Pagination page={current} size={size} total={account.positions.length} setPage={setPage} label="Positions" />
  </>;
}
