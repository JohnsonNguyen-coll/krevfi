import { useState } from 'react';
import { appRoutes, followAppLink, navigateApp } from '../../appRoutes.js';
import { assetInfo, estimatePlatformFee, venues } from '../../markets.js';
import { AssetSelect } from '../../components/AssetSelect.jsx';
import { OrderQuote } from './OrderQuote.jsx';
import { TradeLeg } from './TradeLeg.jsx';
import { TradeSummary } from './TradeSummary.jsx';
import { TradingAccess, useTrading } from './TradingSession.jsx';

export function PairTrade({ draft, update, marketCatalog }) {
  const { asset, size, spread } = draft;
  const { account, config, authenticated, request, reload, applyPosition } = useTrading();
  const assetsByVenue = config?.assetsByVenue ?? {};
  const venueCounts = new Map();
  for (const assets of Object.values(assetsByVenue)) {
    for (const id of assets) venueCounts.set(id, (venueCounts.get(id) ?? 0) + 1);
  }
  const tradeCatalog = new Map([...venueCounts]
    .filter(([, count]) => count >= 2)
    .map(([id]) => [id, marketCatalog.get(id) ?? assetInfo(id)]));
  const eligibleVenues = venues.filter(venue => assetsByVenue[venue.id]?.includes(asset));
  const long = eligibleVenues.some(venue => venue.id === draft.long) ? draft.long : '';
  const short = eligibleVenues.some(venue => venue.id === draft.short) ? draft.short : '';
  const [slippageBps, setSlippageBps] = useState(draft.slippageBps ?? '25');
  const [automatic, setAutomatic] = useState(false);
  const [hold, setHold] = useState(draft.holdMinutes ?? '60');
  const [reopen, setReopen] = useState('15');
  const [quote, setQuote] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const fee = estimatePlatformFee(size);
  const compatible = long && short && long !== short && (draft.pairKey === long + ':' + short + ':' + asset);
  const funding = compatible && fee != null && Number.isFinite(spread) ? Number(size) * spread : null;
  const notional = Number(size);
  const slippage = Number(slippageBps);
  const reason = !long || !short || long === short ? 'Select a venue for each leg.' :
    fee == null || notional > 100_000 ? 'Enter a notional above $0 and up to $100,000 per leg.' :
    !Number.isInteger(slippage) || slippage < 1 || slippage > 200 ? 'Enter a slippage limit from 1 to 200 bps.' :
    automatic && ![hold, reopen].every(value => Number.isInteger(Number(value)) && Number(value) >= 1 && Number(value) <= 43_200)
      ? 'Enter a hold time and reopen delay from 1 minute to 30 days.' :
    !config?.configured ? 'Trading setup is unavailable on this server.' :
    ![long, short].every(venue => config.assetsByVenue?.[venue]?.includes(asset)) ? 'Order entry is unavailable for this asset and venue combination.' :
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
    try {
      const automation = automatic ? { holdMinutes: Number(hold), reopenMinutes: Number(reopen) } : undefined;
      setQuote(await request('quote', { asset, long, short, notional: size, slippageBps: Number(slippageBps), automation }));
    }
    catch (failure) { setError(failure.message); }
    finally { setBusy(false); }
  }

  async function open() {
    setBusy(true);
    setError('');
    try {
      if (quote.automation) {
        await request('bot-start', { id: quote.id });
        await reload().catch(() => {});
      } else applyPosition(await request('execute', { id: quote.id }));
      navigateApp('positions');
    } catch (failure) {
      setError(failure.message);
      setQuote(null);
      await reload().catch(() => {});
    } finally { setBusy(false); }
  }
  return <>
    <section className="app-title"><div><p className="eyebrow">Funding arbitrage</p><h1>Create Bot</h1>
      <p>Choose an asset, size both legs and review the quote before submitting.</p></div>
      <a href={appRoutes.radar} onClick={event => followAppLink(event, "radar")} className="button secondary compact">Funding Radar</a>
    </section>
    <div className="trade-layout">
      <section className="terminal-panel trade-editor" aria-label="Pair configuration">
        <div className="trade-section-heading"><h2>Pair configuration</h2><TradingAccess /></div>
        <div className="trade-mode">
          <span id="trade-mode-label">Execution mode</span>
          <div className="trade-mode-options" role="radiogroup" aria-labelledby="trade-mode-label">
            {[false, true].map(mode => <label key={String(mode)}>
              <input type="radio" name="execution-mode" checked={automatic === mode} disabled={busy}
                onChange={() => { setAutomatic(mode); setQuote(null); setError(''); }} />
              <span>{mode ? 'Automatic' : 'Manual'}</span>
            </label>)}
          </div>
        </div>
        <fieldset className="trade-parameters" disabled={busy}>
        <div className="form-field"><span>Asset</span><AssetSelect marketCatalog={tradeCatalog} value={asset}
          disabled={busy || !tradeCatalog.size} onChange={asset => edit({
            asset,
            long: assetsByVenue[long]?.includes(asset) ? long : '',
            short: assetsByVenue[short]?.includes(asset) ? short : '',
          })} /></div>
        <label className="form-field"><span>Target USD per leg</span><input type="number" min="1" step="any" value={size}
          onChange={event => edit({ size: event.target.value })} /></label>
        <label className="form-field"><span>Max slippage, bps</span><input type="number" min="1" max="200" value={slippageBps}
          onChange={event => { setSlippageBps(event.target.value); setQuote(null); }} /></label>
        {(automatic || draft.holdMinutes) && <label className="form-field">
          <span>{automatic ? 'Hold time, minutes' : 'Planned hold, minutes (manual close)'}</span>
          <input type="number" min="1" max="43200" value={hold}
            onChange={event => { setHold(event.target.value); setQuote(null); }} />
        </label>}
        {automatic && <label className="form-field"><span>Reopen delay, minutes</span><input type="number" min="1" max="43200" value={reopen}
            onChange={event => { setReopen(event.target.value); setQuote(null); }} /></label>
        }
      </fieldset>
        <div className="pair-grid trade-legs">
          <TradeLeg availableVenues={eligibleVenues} side="long" venue={long} exclude={short} disabled={busy} onChange={long => edit({ long })} />
          <TradeLeg availableVenues={eligibleVenues} side="short" venue={short} exclude={long} disabled={busy} onChange={short => edit({ short })} />
        </div>
      </section>
      <TradeSummary asset={asset} market={marketCatalog.get(asset)} size={size} fee={fee} funding={funding}
        apr={compatible ? draft.apr : null} reason={reason} busy={busy} review={review} automatic={automatic} />
    </div>
    {error && <p className="notice" role="alert">{error}</p>}
    {quote && !reason && <section className="terminal-panel quote-panel">
      <OrderQuote quote={quote} busy={busy} enabled={config.enabled} network={config.network} confirm={open} />
    </section>}
  </>;
}
