import { apiFetch } from '../../api.js';
import { useEffect, useState } from 'react';
import { VenueSelect } from '../../components/VenueSelect.jsx';
import { AssetSelect } from '../../components/AssetSelect.jsx';
import { Asset, Venue } from '../../components/MarketIdentity.jsx';
import { Modal } from '../../components/Modal.jsx';
import { assetInfo, money, venues, venueName } from '../../markets.js';
import { TradingAccess, useTrading } from './TradingSession.jsx';
import { VenueConnection } from './VenueConnection.jsx';
import './marketMaking.css';

const fields = [
  ['orderUsd', 'Order size per side', '$', 12, 10_000, 1],
  ['distanceBps', 'Distance from mid', 'bps', 1, 200, 0.1],
  ['inventoryUsd', 'Inventory limit at start', '$', 12, 50_000, 1],
  ['levels', 'Levels per side', '', 1, 3, 1],
  ['stopUsd', 'Session stop loss', '$', 0.01, 50000, 0.01],
  ['refreshSeconds', 'Refresh quotes every', 'sec', 5, 60, 1],
  ['durationMinutes', 'Stop after', 'min', 1, 60, 1],
  ['slippage', 'Exit slippage', 'bps', 1, 100, 1],
  ['makerBps', 'Maker fee', 'bps', -10, 100, 0.01],
  ['takerBps', 'Exit taker fee', 'bps', 0, 100, 0.01],
];
const switches = [
  ['smart', 'Smart spread', 'Widen quotes when the mid price moves.'],
  ['balance', 'Inventory balancing', 'Move the reducing side closer to the market.'],
  ['windDown', 'Auto Wind Down', 'Try a reduce-only exit on stop, timeout or loss limit.'],
];
const defaults = { orderUsd: '25', distanceBps: '12', inventoryUsd: '75', refreshSeconds: '10', durationMinutes: '15',
  smart: true, balance: true, windDown: false, levels: '1', slippage: '20', stopUsd: '5', makerBps: '2', takerBps: '5' };

function OrderBook({ values, venue, asset, available, market }) {
  const [snapshot, setSnapshot] = useState(null);
  useEffect(() => {
    if (!available) return;
    let timer;
    const controller = new AbortController();
    async function poll() {
      try {
        const response = await apiFetch('/api/trading/mm-book?' + new URLSearchParams({ venue, asset }), { signal: controller.signal });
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
  }, [venue, asset, available]);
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
    {!book ? <p className="maker-notice" role="status">{!available ? 'Market data is available on mainnet.'
      : selected?.error ?? 'Loading order book…'}</p> : <>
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
      <div className="maker-ladder">
        <h3>Base quotes</h3>
        <p>Before tick rounding, spread adjustments and inventory limits</p>
        {Array.from({ length: Math.min(3, Math.max(0, Number(values.levels))) }, (_, n) => {
          const shift = mid * Number(values.distanceBps) * (n + 1) / 10000;
          const price = value => value.toLocaleString('en-US', { maximumSignificantDigits: 7 });
          return <div key={n} className="number">
            <span className="positive">{price(Math.min(bid, mid - shift))}</span>
            <span>{money(values.orderUsd / values.levels)} / side</span>
            <span className="negative">{price(Math.max(ask, mid + shift))}</span>
          </div>;
        })}
      </div>
      <p className="maker-book-time">Updated {new Date(book.asOf).toLocaleTimeString()}</p>
    </>}
  </section>;
}

const labels = { submitting: 'Submitting', closing: 'Wind Down', quoting: 'Quoting', checking: 'Checking orders', cleanup: 'Clearing quotes', stopping: 'Stopping', paused: 'Paused', stopped: 'Stopped' };

function MakerSessions({ sessions, stop, busy }) {
  const [target, setTarget] = useState('10000');
  const [filter, setFilter] = useState('');
  const rows = sessions.filter(s => !filter || s.venue === filter);
  const volume = rows.reduce((sum, s) => sum + Number(s.makerVolume ?? 0), 0);
  return <section className="terminal-panel maker-sessions" aria-labelledby="maker-session-title">
    <header className="maker-section-head"><h2 id="maker-session-title">Sessions</h2></header>
    <div className="maker-rewards">
      <div><strong>Rewards tracker</strong><p>Settled maker volume across sessions. Point eligibility depends on the venue.</p></div>
      <VenueSelect filter value={filter} onChange={setFilter} />
      <label className="form-field">Volume goal ($)<input type="number" min="1" value={target} onChange={e => setTarget(e.target.value)} /></label>
      <div className="maker-progress"><strong className="number">{money(volume)}</strong>
        <progress aria-label="Maker volume" value={volume} max={Math.max(1, Number(target))} /></div>
    </div>
    {rows.length ? rows.slice(0, 8).map(session => <article className="maker-session" key={session.id}>
      <div className="maker-session-title">
        <h3><Asset id={session.asset} /></h3><Venue id={session.venue} />
        <span className={'position-status ' + (session.status === 'quoting' ? 'positive' : session.nextAt != null ? 'pending' : '')}>
          {labels[session.status] ?? session.status}
        </span>
      </div>
      <dl>
        <div><dt>Est. PnL</dt><dd className={session.pnl > 0 ? 'positive' : session.pnl < 0 ? 'negative' : ''}>{session.pnl == null ? '—' : money(session.pnl)}</dd></div>
        <div><dt>Filled volume</dt><dd>{money(session.volume ?? 0)}</dd></div>
        <div><dt>Est. fees</dt><dd>{money(session.fees ?? 0)}</dd></div>
        <div><dt>Inventory</dt><dd>{session.inventory} {session.asset}</dd></div>
        <div><dt>Order size</dt><dd>{money(session.orderUsd)} / side</dd></div>
        <div><dt>Session ends</dt><dd>{new Date(session.endAt).toLocaleTimeString()}</dd></div></dl>
      {session.quotes.length > 0 && <div className="maker-session-quotes">{session.quotes.map(order =>
        <span className={'number ' + (order.side === 'buy' ? 'positive' : 'negative')} key={order.id}>
          {order.side === 'buy' ? 'Bid' : 'Ask'} {order.quantity} @ {order.price}
        </span>)}</div>}
      {session.lossTriggered && <strong className="negative">Stop loss triggered</strong>}
      {session.note && <p className="maker-notice">{session.note}</p>}
      {session.nextAt != null && <button className="button secondary compact" disabled={busy || session.status === 'closing' || session.status === 'stopping' || session.status === 'cleanup'}
        onClick={() => stop(session.id)}>{session.windDown ? 'Stop & wind down' : 'Stop & cancel quotes'}</button>}
    </article>) : <p className="maker-notice">No Market Making sessions yet.</p>}
  </section>;
}

export function MarketMaking({ marketCatalog }) {
  const { config, account, authenticated, request } = useTrading();
  const [venue, setVenue] = useState('tradexyz');
  const [asset, setAsset] = useState('GOLD');
  const [values, setValues] = useState(defaults);
  const [sessions, setSessions] = useState([]);
  const [review, setReview] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [listError, setListError] = useState('');
  const catalog = new Map((config?.assetsByVenue?.[venue] ?? []).map(id => [id, marketCatalog.get(id) ?? assetInfo(id)]));
  const market = catalog.get(asset);
  const shown = fields.filter(([key]) => values.windDown || !['slippage', 'takerBps'].includes(key));
  function changeVenue(id) {
    setVenue(id);
    setValues(prev => ({ ...prev, makerBps: defaults.makerBps, takerBps: defaults.takerBps }));
    setError('');
    const choices = config?.assetsByVenue?.[id] ?? [];
    setAsset(choices.includes(asset) ? asset : choices.includes('BTC') ? 'BTC' : choices[0] ?? '');
  }
  const connected = account.connections.includes(venue);
  const running = sessions.some(session => session.nextAt != null);
  useEffect(() => {
    if (!authenticated || !config?.configured) { setSessions([]); return; }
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

  const renderField = ([key, label, unit, min, max, step]) => <label key={key} className="form-field">
            <span>{label}</span><span className="maker-input"><input type="number" value={values[key]} required
              {...{ min, max, step }} onChange={event => setValues(previous => ({ ...previous, [key]: event.target.value }))} />
              <small>{unit}</small></span>
          </label>;
  const reason = !config ? 'Checking trading availability…' : !config.marketMaking ? 'Order submission is unavailable on this server.'
    : !authenticated ? 'Sign in to configure a live session.' : !connected ? 'Connect this venue to review a session.'
      : running ? 'Stop the current session before starting another.' : !market ? 'Choose a valid market.'
        : Number(values.orderUsd) < Number(values.levels) * 12 ? 'Allow at least $12 per level.'
        : Number(values.inventoryUsd) < Number(values.orderUsd) ? 'Inventory limit must cover one order.' : '';

  return <div className="maker-page">
    <section className="app-title"><div><h1>Market Making</h1>
      <p>Set your spread, manage inventory and track maker fills.</p></div>
    </section>
    <div className="maker-layout">
      <section className="terminal-panel maker-setup" aria-labelledby="maker-setup-title">
        <header className="maker-section-head"><h2 id="maker-setup-title">Quote setup</h2><span className={connected ? 'positive' : 'muted'}>{connected ? 'Connected' : 'Post-only'}</span></header>
        <form className="maker-form" onSubmit={event => { event.preventDefault(); setError(''); setReview(true); }}>
          <div className="form-field"><span>Venue</span>
            <VenueSelect availableVenues={venues.filter(v => config?.venues?.includes(v.id))} value={venue} onChange={changeVenue} />
          </div>
          <div className="form-field"><span>Market</span><AssetSelect marketCatalog={catalog} value={asset} disabled={!catalog.size}
            onChange={setAsset} /></div>
          {shown.slice(0, 4).map(renderField)}
          <div className="maker-switches">{switches.map(([key, label, hint]) => <label key={key}>
            <span><strong>{label}</strong><small>{hint}</small></span>
            <input type="checkbox" role="switch" checked={values[key]} onChange={e => setValues({ ...values, [key]: e.target.checked })} />
          </label>)}</div>
          {shown.slice(4, 6).map(renderField)}
          <details className="maker-advanced"><summary>Timing & fee assumptions</summary>
            <div>{shown.slice(6).map(renderField)}</div>
            <p>Set your venue rates in bps. PnL uses confirmed fills and mid price, excluding funding and gas.</p>
          </details>
          <div className="maker-form-actions"><button type="submit" className="button" disabled={Boolean(reason) || busy}>Review session</button>
            {reason && <p>{reason}</p>}
          </div>
        </form>
        {!authenticated ? <div className="maker-connection"><TradingAccess /></div>
          : !connected && <div className="maker-connection"><VenueConnection key={venue} venue={venue} /></div>}
        {error && !review && <p className="maker-notice negative" role="alert">{error}</p>}
      </section>
      <OrderBook values={values} key={venue} venue={venue} asset={asset} market={market} available={Boolean(market && config?.network === 'mainnet')} />
    </div>
    {authenticated && <><MakerSessions sessions={sessions} busy={busy} stop={id => changeSession('mm-stop', { id })} />
      {listError && <p className="maker-notice negative" role="alert">{listError}</p>}</>}

    {review && <Modal className="maker-dialog" title={'Start ' + asset + ' Market Making'} subtitle={venueName(venue) + ' · Mainnet'}
      onClose={() => { if (!busy) setReview(false); }}>
      <div className="maker-dialog-body">
        <dl>{shown.map(([key, label, unit]) => <div key={key}><dt>{label}</dt>
          <dd>{unit === '$' ? money(Number(values[key])) : values[key] + ' ' + unit}</dd></div>)}</dl>
        <p>{switches.filter(([key]) => values[key]).map(([, label]) => label).join(' · ') || 'Fixed spread'}</p>
        <p>Up to {values.levels * 2} post-only orders, {money(values.orderUsd / values.levels)} per level. Loss checks run each cycle and cannot guarantee a maximum loss.</p>
        <p>{values.windDown ? 'Stopping attempts one reduce-only taker exit. Partial fills can leave inventory.' : 'Stopping cancels quotes and leaves filled positions open.'}</p>
        <p>If the connection to the venue is lost, cancellation may be delayed. You can cancel orders directly on the venue.</p>
        {error && <p className="negative" role="alert">{error}</p>}
        <button type="button" className="button" disabled={busy || Boolean(reason)}
          onClick={() => changeSession('mm-start', { venue, asset, ...values })}>{busy ? 'Starting…' : 'Start on mainnet'}</button>
      </div>
    </Modal>}
  </div>;
}
