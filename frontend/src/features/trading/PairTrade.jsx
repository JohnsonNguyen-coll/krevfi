import { Venue } from '../../components/MarketIdentity.jsx';
import { assets, estimatePlatformFee, money, venues } from '../../markets.js';

export function PairTrade({ draft, update }) {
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
