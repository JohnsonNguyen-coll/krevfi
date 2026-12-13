import { useEffect, useState } from 'react';
import { AssetSelect } from '../../components/AssetSelect.jsx';
import { Asset, Venue } from '../../components/MarketIdentity.jsx';
import { Modal } from '../../components/Modal.jsx';
import { assetInfo, money } from '../../markets.js';
import { TradingAccess, useTrading } from './TradingSession.jsx';
import { VenueConnection } from './VenueConnection.jsx';
import './marketMaking.css';

const fields = [
  ['orderUsd', 'Order size per side', '$', 12, 10_000, 1],
  ['distanceBps', 'Distance from mid', 'bps', 1, 200, 0.1],
  ['inventoryUsd', 'Inventory limit at start', '$', 12, 50_000, 1],
  ['refreshSeconds', 'Refresh quotes every', 'sec', 5, 60, 1],
  ['durationMinutes', 'Stop after', 'min', 1, 60, 1],
];
const defaults = { orderUsd: '25', distanceBps: '12', inventoryUsd: '75', refreshSeconds: '10', durationMinutes: '15' };
const venue = 'tradexyz';

function OrderBook({ asset, available, market }) {
  const [snapshot, setSnapshot] = useState(null);
  useEffect(() => {
    if (!available) return;
    let timer;
    const controller = new AbortController();
    async function poll() {
      try {
        const response = await fetch('/api/trading/mm-book?' + new URLSearchParams({ asset }), { signal: controller.signal });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error);
        if (!controller.signal.aborted) setSnapshot({ asset, data });
      } catch (error) {
        if (!controller.signal.aborted) setSnapshot({ asset, error: error.message });
      } finally {
        if (!controller.signal.aborted) timer = setTimeout(poll, 4_000);
      }
    }
    void poll();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [asset, available]);
  const selected = snapshot?.asset === asset ? snapshot : null;
  const book = selected?.data;
  const bid = Number(book?.bids[0]?.[0]);
  const ask = Number(book?.asks[0]?.[0]);
  const mid = (bid + ask) / 2;
  const largest = book ? Math.max(...[...book.bids, ...book.asks].map(([, size]) => Number(size))) : 1;
  return <section className="terminal-panel maker-book" aria-labelledby="maker-book-title">
    <header className="maker-section-head">
      <h2 id="maker-book-title">Order book</h2>
      <Asset id={asset} data={market} />
    </header>
    {!book ? <p className="maker-notice" role="status">{!available ? 'TradeXYZ market data is available on mainnet.'
      : selected?.error ?? 'Loading TradeXYZ order book…'}</p> : <>
      <dl className="maker-book-metrics">
        <div><dt>Mid price</dt><dd>{money(mid)}</dd></div>
        <div><dt>Spread</dt><dd>{((ask - bid) / mid * 10_000).toFixed(2)} bps</dd></div>
      </dl>
      <div className="maker-depth">
        {[['Bids', book.bids, 'positive'], ['Asks', book.asks, 'negative']].map(([title, rows, tone]) => <div key={title}>
          <h3 className={tone}>{title}</h3>
          <table aria-label={title}><thead><tr><th>Price</th><th>Size</th></tr></thead>
            <tbody>{rows.map(([price, size]) => <tr key={price} className={'maker-level ' + tone}
              style={{ '--depth': (Number(size) / largest * 100) + '%' }}>
              <td className="number">{price}</td><td className="number">{size}</td></tr>)}</tbody>
          </table>
        </div>)}
      </div>
      <p className="maker-book-time">Updated {new Date(book.asOf).toLocaleTimeString()}</p>
    </>}
  </section>;
}

const labels = { quoting: 'Quoting', checking: 'Checking orders', cleanup: 'Clearing quotes', stopping: 'Stopping', paused: 'Paused', stopped: 'Stopped' };

function MakerSessions({ sessions, stop, busy }) {
  return <section className="terminal-panel maker-sessions" aria-labelledby="maker-session-title">
    <header className="maker-section-head"><h2 id="maker-session-title">Sessions</h2></header>
    {sessions.length ? sessions.slice(0, 8).map(session => <article className="maker-session" key={session.id}>
      <div className="maker-session-title">
        <h3><Asset id={session.asset} /></h3>
        <span className={'position-status ' + (session.status === 'quoting' ? 'positive' : session.nextAt != null ? 'pending' : '')}>
          {labels[session.status] ?? session.status}
        </span>
      </div>
      <dl><div><dt>Inventory</dt><dd>{session.inventory} {session.asset}</dd></div>
        <div><dt>Order size</dt><dd>{money(session.orderUsd)} / side</dd></div>
        <div><dt>Session ends</dt><dd>{new Date(session.endAt).toLocaleTimeString()}</dd></div></dl>
      {session.quotes.length > 0 && <div className="maker-session-quotes">{session.quotes.map(order =>
        <span className={'number ' + (order.side === 'buy' ? 'positive' : 'negative')} key={order.id}>
          {order.side === 'buy' ? 'Bid' : 'Ask'} {order.quantity} @ {order.price}
        </span>)}</div>}
      {session.note && <p className="maker-notice">{session.note}</p>}
      {session.nextAt != null && <button className="button secondary compact" disabled={busy || session.status === 'stopping' || session.status === 'cleanup'}
        onClick={() => stop(session.id)}>Stop & cancel quotes</button>}
    </article>) : <p className="maker-notice">No Market Making sessions yet.</p>}
  </section>;
}

export function MarketMaking({ marketCatalog }) {
  const { config, account, authenticated, request } = useTrading();
  const [asset, setAsset] = useState('GOLD');
  const [values, setValues] = useState(defaults);
  const [sessions, setSessions] = useState([]);
  const [review, setReview] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [listError, setListError] = useState('');
  const catalog = new Map((config?.assetsByVenue?.[venue] ?? []).map(id => [id, marketCatalog.get(id) ?? assetInfo(id)]));
  const market = catalog.get(asset);
  const connected = account.connections.includes(venue);
  const running = sessions.some(session => session.nextAt != null);
  useEffect(() => {
    if (!authenticated || !config?.configured) return;
    let stopped = false, timer;
    async function refresh() {
      try {
        const data = await request('mm-sessions');
        if (!stopped) { setSessions(data.sessions); setListError(''); }
      } catch {
        if (!stopped) setListError('Could not refresh Market Making sessions.');
      } finally {
        if (!stopped) timer = setTimeout(refresh, 4_000);
      }
    }
    void refresh();
    return () => { stopped = true; clearTimeout(timer); };
  }, [authenticated, config?.configured, request]);

  async function changeSession(route, input) {
    setBusy(true);
    setError('');
    try {
      const session = await request(route, input);
      setSessions(previous => [session, ...previous.filter(item => item.id !== session.id)]);
      setReview(false);
    } catch (failure) {
      setError(failure.message);
    } finally {
      setBusy(false);
    }
  }

  const reason = !config ? 'Checking trading availability…' : !config.marketMaking ? 'Order submission is unavailable on this server.'
    : !authenticated ? 'Sign in to configure a live session.' : !connected ? 'Connect TradeXYZ to review a session.'
      : running ? 'Stop the current session before starting another.' : !market ? 'Choose a valid TradeXYZ market.'
        : Number(values.inventoryUsd) < Number(values.orderUsd) ? 'Inventory limit must cover one order.' : '';

  return <div className="maker-page">
    <section className="app-title"><div><p className="eyebrow">TradeXYZ</p><h1>Market Making</h1>
      <p>Quote both sides of the book and control how much inventory you can build.</p></div>
    </section>
    <div className="maker-layout">
      <section className="terminal-panel maker-setup" aria-labelledby="maker-setup-title">
        <header className="maker-section-head"><h2 id="maker-setup-title">Quote setup</h2><Venue id={venue} /></header>
        <form className="maker-form" onSubmit={event => { event.preventDefault(); setError(''); setReview(true); }}>
          <div className="form-field maker-market"><span>Market</span><AssetSelect marketCatalog={catalog} value={asset} disabled={!catalog.size}
            onChange={setAsset} /></div>
          {fields.map(([key, label, unit, min, max, step]) => <label key={key} className="form-field">
            <span>{label}</span><span className="maker-input"><input type="number" value={values[key]} required
              {...{ min, max, step }} onChange={event => setValues(previous => ({ ...previous, [key]: event.target.value }))} />
              <small>{unit}</small></span>
          </label>)}
          <div className="maker-form-actions"><button type="submit" className="button" disabled={Boolean(reason) || busy}>Review session</button>
            {reason && <p>{reason}</p>}
          </div>
        </form>
        {!authenticated ? <div className="maker-connection"><TradingAccess /></div>
          : !connected && <div className="maker-connection"><VenueConnection venue={venue} /></div>}
        {error && !review && <p className="maker-notice negative" role="alert">{error}</p>}
      </section>
      <OrderBook asset={asset} market={market} available={Boolean(market && config?.network === 'mainnet')} />
    </div>

    {authenticated && <><MakerSessions sessions={sessions} busy={busy} stop={id => changeSession('mm-stop', { id })} />
      {listError && <p className="maker-notice negative" role="alert">{listError}</p>}</>}

    {review && <Modal className="maker-dialog" title={'Start ' + asset + ' Market Making'} subtitle="TradeXYZ · Mainnet"
      onClose={() => { if (!busy) setReview(false); }}>
      <div className="maker-dialog-body">
        <dl>{fields.map(([key, label, unit]) => <div key={key}><dt>{label}</dt>
          <dd>{unit === '$' ? money(Number(values[key])) : values[key] + ' ' + unit}</dd></div>)}</dl>
        <p>Post-only orders can fill on either side. Stopping cancels the bot’s remaining quotes. Filled positions stay open on TradeXYZ.</p>
        <p>If the connection to TradeXYZ is lost, cancellation may be delayed. You can cancel orders directly on the venue.</p>
        {error && <p className="negative" role="alert">{error}</p>}
        <button type="button" className="button" disabled={busy || Boolean(reason)}
          onClick={() => changeSession('mm-start', { asset, ...values })}>{busy ? 'Starting…' : 'Start on mainnet'}</button>
      </div>
    </Modal>}
  </div>;
}
