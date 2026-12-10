import { useState } from 'react';
import { estimatePlatformFee } from '../../markets.js';
import { AssetSelect } from '../../components/AssetSelect.jsx';
import { OrderQuote } from './OrderQuote.jsx';
import { TradeLeg } from './TradeLeg.jsx';
import { TradeSummary } from './TradeSummary.jsx';
import { TradingAccess, useTrading } from './TradingSession.jsx';

const orderAssets = new Set(['NVDA', 'TSLA', 'AAPL', 'MSFT']);

export function PairTrade({ draft, update, marketCatalog }) {
  const { long, short, asset, size, spread } = draft;
  const { account, config, authenticated, request, reload } = useTrading();
  const [slippageBps, setSlippageBps] = useState('25');
  const [quote, setQuote] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const fee = estimatePlatformFee(size);
  const compatible = long && short && long !== short && (draft.pairKey === long + ':' + short + ':' + asset);
  const funding = compatible && fee != null && Number.isFinite(spread) ? Number(size) * spread : null;
  const notional = Number(size);
  const slippage = Number(slippageBps);
  const reason = !long || !short || long === short ? 'Select a venue for each leg.' :
    !orderAssets.has(asset) ? 'This market is available for funding research. Order entry covers supported equity pairs.' :
    fee == null || notional > 100_000 ? 'Enter a notional above $0 and up to $100,000 per leg.' :
    !Number.isInteger(slippage) || slippage < 1 || slippage > 200 ? 'Enter a slippage limit from 1 to 200 bps.' :
    !config?.configured ? 'Trading setup is unavailable on this server.' :
    ![long, short].every(venue => config.venues.includes(venue)) ? 'Order entry for this venue pair is unavailable.' :
    !authenticated ? 'Sign in and connect both venues to review a quote.' :
    ![long, short].every(venue => account.connections.includes(venue)) ? 'Connect both venues to review a quote.' : '';

  function edit(changes) {
    setQuote(null);
    setError('');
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
      <p>Choose an asset, size both legs and review the quote before submitting.</p></div>
      <a href="#radar" className="button secondary compact">Funding Radar</a>
    </section>
    <div className="trade-layout">
      <section className="terminal-panel trade-editor" aria-label="Pair configuration">
        <div className="trade-section-heading"><h2>Pair configuration</h2><TradingAccess /></div>
        <fieldset className="trade-parameters" disabled={busy}>
        <div className="form-field"><span>Asset</span><AssetSelect marketCatalog={marketCatalog} value={asset}
          disabled={busy} onChange={asset => edit({ asset })} /></div>
        <label className="form-field"><span>Target USD per leg</span><input type="number" min="1" step="any" value={size}
          onChange={event => edit({ size: event.target.value })} /></label>
        <label className="form-field"><span>Max slippage, bps</span><input type="number" min="1" max="200" value={slippageBps}
          onChange={event => { setSlippageBps(event.target.value); setQuote(null); }} /></label>
      </fieldset>
        <div className="pair-grid trade-legs">
          <TradeLeg side="long" venue={long} exclude={short} disabled={busy} onChange={long => edit({ long })} />
          <TradeLeg side="short" venue={short} exclude={long} disabled={busy} onChange={short => edit({ short })} />
        </div>
      </section>
      <TradeSummary asset={asset} market={marketCatalog.get(asset)} size={size} fee={fee} funding={funding}
        apr={compatible ? draft.apr : null} reason={reason} busy={busy} review={review} />
    </div>
    {error && <p className="notice" role="alert">{error}</p>}
    {quote && !reason && <section className="terminal-panel quote-panel">
      <OrderQuote quote={quote} busy={busy} enabled={config.enabled} network={config.network} confirm={open} />
    </section>}
  </>;
}
