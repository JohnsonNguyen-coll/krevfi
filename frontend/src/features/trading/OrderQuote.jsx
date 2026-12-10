import { useEffect, useState } from 'react';
import { money, venueName } from '../../markets.js';

export function OrderQuote({ quote, busy, enabled, network, confirm }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 500);
    return () => window.clearInterval(id);
  }, []);
  const remaining = Math.max(0, Math.ceil((quote.expires - now) / 1000));
  const action = quote.action === 'open' ? 'Open pair' : 'Close pair';
  return <div className="order-quote">
    <div className="toolbar"><strong>{action} · {quote.asset}</strong><span>{remaining ? remaining + 's to confirm' : 'Quote expired'}</span></div>
    <div className="pair-grid">{quote.legs.map(leg => <div className="leg" key={leg.venue}>
      <strong>{venueName(leg.venue)} · {leg.side === 'buy' ? 'Buy' : 'Sell'}</strong>
      <dl>
        <div><dt>Quantity</dt><dd>{leg.quantity} {quote.asset}</dd></div>
        <div><dt>Limit price</dt><dd>{money(leg.limit)}</dd></div>
        <div><dt>Estimated notional</dt><dd>{money(leg.value)}</dd></div>
        <div><dt>Estimated slippage vs mid</dt><dd>{money(leg.slippage)}</dd></div>
        <div><dt>Exchange fee</dt><dd>{leg.fee == null ? 'Unavailable' : money(leg.fee)}</dd></div>
      </dl>
    </div>)}</div>
    <p className="notice">Each venue can fill independently. If one leg fills less, the pair can have directional exposure.</p>
    <button className="button" disabled={busy || !enabled || !remaining} onClick={confirm}>
      {busy ? 'Submitting…' : action + (network === 'mainnet' ? ' on mainnet' : ' on testnet')}
    </button>
  </div>;
}
