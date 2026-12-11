import { useEffect, useState } from 'react';
import { money, venueName } from '../../markets.js';

export function OrderQuote({ quote, busy, enabled, network, confirm }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 500);
    return () => window.clearInterval(id);
  }, []);
  const remaining = Math.max(0, Math.ceil((quote.expires - now) / 1000));
  const action = quote.automation ? 'Start automatic bot' : quote.action === 'open' ? 'Open pair' : 'Wind Down';
  return <div className="order-quote">
    <div className="toolbar"><strong>{action} · {quote.asset}</strong><span>{remaining ? remaining + 's to confirm' : 'Quote expired'}</span></div>
    <div className="pair-grid">{quote.legs.map(leg => <div className="leg" key={leg.venue}>
      <strong>{venueName(leg.venue)} · {leg.side === 'buy' ? 'Buy' : 'Sell'}</strong>
      <dl>
        <div><dt>Quantity</dt><dd>{leg.quantity} {quote.asset}</dd></div>
        <div><dt>Limit price</dt><dd>${leg.limit}</dd></div>
        <div><dt>Estimated notional</dt><dd>{money(leg.value)}</dd></div>
        <div><dt>Estimated slippage vs mid</dt><dd>{money(leg.slippage)}</dd></div>
        <div><dt>Exchange fee</dt><dd>{leg.fee == null ? 'Unavailable' : money(leg.fee)}</dd></div>
      </dl>
    </div>)}</div>
    {quote.outside?.length > 0 && <p className="notice">
      Expected to remain outside this pair after Wind Down{' '}
      {quote.outside.map(leg => venueName(leg.venue) + ' · ' + leg.quantity + ' ' + quote.asset).join(', ')}.
    </p>}
    {quote.entrySpread && <div className="toolbar">
      <span>Estimated entry spread <strong className={Number(quote.entrySpread.estimated) > 0 ? 'negative' : Number(quote.entrySpread.estimated) < 0 ? 'positive' : undefined}>{money(quote.entrySpread.estimated)}</strong></span>
      <span>At both price limits <strong>{money(quote.entrySpread.worst)}</strong></span>
      <span>Positive is a cost. Excludes fees.</span>
    </div>}
    {quote.automation && <p className="notice">
      Hold each pair for {quote.automation.holdMinutes} min after both legs open. After closing, wait {quote.automation.reopenMinutes} min
      before opening the same pair again. Reopening uses fresh quotes, {quote.slippageBps} bps slippage per leg and this quote’s
      maximum entry spread of {Number(quote.entrySpread.worstBps).toFixed(2)} bps. Stop the bot in Positions.
    </p>}
    {quote.action === 'close' && quote.legs.length === 2
      ? <p className="notice">If only one leg closes, Wind Down can try the remaining size once at the same limit price.</p>
      : <p className="notice">Each venue can fill independently. Any remaining position stays open.</p>}
    <button className="button" disabled={busy || !enabled || !remaining} onClick={confirm}>
      {busy ? 'Submitting…' : action + (network === 'mainnet' ? ' on mainnet' : ' on testnet')}
    </button>
  </div>;
}
