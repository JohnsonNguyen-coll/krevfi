import { useState } from 'react';
import { Venue } from '../../components/MarketIdentity.jsx';
import { estimatePlatformFee, money, venues } from '../../markets.js';
import { AssetSelect } from '../../components/AssetSelect.jsx';
import { OrderQuote } from './OrderQuote.jsx';
import { TradingAccess, useTrading } from './TradingSession.jsx';
import { VenueConnection } from './VenueConnection.jsx';

const orderAssets = new Set(['NVDA', 'TSLA', 'AAPL', 'MSFT']);

export function PairTrade({ draft, update, marketCatalog }) {
  const { long, short, asset, size, spread } = draft;
  const { account, config, authenticated, request, reload } = useTrading();
  const [slippageBps, setSlippageBps] = useState('25');
  const [quote, setQuote] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const fee = estimatePlatformFee(size);
  const funding = fee != null && Number.isFinite(spread) ? Number(size) * spread : null;
  const compatible = long && short && long !== short && (draft.pairKey === long + ':' + short + ':' + asset);
  const canQuote = authenticated && config?.configured && orderAssets.has(asset) &&
    long !== short && [long, short].every(venue => config.venues.includes(venue) && account.connections.includes(venue));

  function edit(changes) {
    setQuote(null);
    update(changes);
  }

  async function review() {
    setBusy(true);
    setQuote(null);
    setError('');
    try { setQuote(await request('quote', { asset, long, short, notional: size, slippageBps: Number(slippageBps) })); }
    catch (failure) { setError(failure.message); }
    finally { setBusy(false); }
  }

  async function open() {
    setBusy(true);
    setError('');
    try {
      await request('execute', { id: quote.id });
      await reload();
      window.location.hash = 'positions';
    } catch (failure) {
      setError(failure.message);
      setQuote(null);
      await reload().catch(() => {});
    } finally { setBusy(false); }
  }
  return <>
    <section className="app-title"><div><p className="eyebrow">Funding arbitrage</p><h1>Create Bot</h1>
      <p>Configure both legs and review trading costs.</p></div></section>
    <section className="terminal-panel">
      <TradingAccess />
      <fieldset className="toolbar trade-fields" disabled={busy}>
        <label className="form-field"><span>Asset</span><AssetSelect marketCatalog={marketCatalog} value={asset}
          onChange={asset => edit({ asset })} /></label>
        <label className="form-field"><span>Target USD per leg</span><input type="number" min="1" step="any" value={size}
          onChange={event => edit({ size: event.target.value })} /></label>
        <label className="form-field"><span>Max slippage, bps</span><input type="number" min="1" max="200" value={slippageBps}
          onChange={event => { setSlippageBps(event.target.value); setQuote(null); }} /></label>
      </fieldset>
      <div className="pair-grid">
        {['long', 'short'].map(side => <section className="leg" key={side}>
          <div className="leg-title"><strong>{side === 'long' ? 'Long' : 'Short'}</strong>{draft[side] && <Venue id={draft[side]} />}</div>
          <label className="form-field"><span>Venue</span><select disabled={busy} value={draft[side]} onChange={event => edit({ [side]: event.target.value })}>
            <option value="">Choose venue</option>{venues.map(row => <option key={row.id} value={row.id} disabled={row.id === draft[side === 'long' ? 'short' : 'long']}>{row.name}</option>)}
          </select></label>
          {draft[side] && <VenueConnection key={draft[side]} venue={draft[side]} />}
        </section>)}
      </div>
      <div className="trade-summary">
        <dl>
          <div><dt>Proposed Krevfi rate</dt><dd>0.03%</dd></div>
          <div><dt>Proposed fee, open + close</dt><dd>{fee == null ? '—' : money(fee)}</dd></div>
          {compatible && funding !== null && <div><dt>Funding over the selected past window</dt><dd>{money(funding)}</dd></div>}
        </dl>
        <div className="trade-actions"><button className="button" disabled={!canQuote || busy} onClick={review}>Review open quote</button></div>
      </div>
      {!orderAssets.has(asset) && <p className="notice">This asset is available for funding research. Trading is available on supported equity pairs.</p>}
      {error && <p className="notice" role="alert">{error}</p>}
      {quote && canQuote && <OrderQuote quote={quote} busy={busy} enabled={config.enabled} network={config.network} confirm={open} />}
    </section>
  </>;
}
