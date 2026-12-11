import { Asset } from '../../components/MarketIdentity.jsx';
import { money, percent, valueTone } from '../../markets.js';

const signedMoney = value => (value > 0 ? '+' : '') + money(value);

export function TradeSummary({ asset, market, size, fee, funding, apr, reason, busy, review, automatic }) {
  const validSize = Number.isFinite(Number(size)) && Number(size) > 0;
  return <aside className="terminal-panel review-panel" aria-label="Pair summary">
    <div className="review-heading">
      <h2>Pair summary</h2>
      <Asset id={asset} data={market} />
    </div>
    <dl className="review-metrics">
      <div><dt>Target notional per leg</dt><dd>{validSize ? money(Number(size)) : '—'}</dd></div>
      {funding !== null && <div><dt>Funding for selected past window</dt>
        <dd className={valueTone(funding)}>{signedMoney(funding)}</dd></div>}
      {Number.isFinite(apr) && <div><dt>Historical APR</dt><dd className={valueTone(apr)}>{percent(apr)}</dd></div>}
      <div><dt>Proposed Krevfi rate</dt><dd>0.03%</dd></div>
      <div><dt>Proposed fee, open + close</dt><dd>{fee === null ? '—' : money(fee)}</dd></div>
    </dl>
    <div className="review-actions">
      <button type="button" className="button" disabled={Boolean(reason) || busy} onClick={review}>
        {busy ? 'Working…' : automatic ? 'Review automatic bot' : 'Review open quote'}
      </button>
      <p>{reason || 'Review venue prices and slippage before confirming either leg.'}</p>
    </div>
  </aside>;
}
