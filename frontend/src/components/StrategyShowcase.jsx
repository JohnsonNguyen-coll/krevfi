import { useState } from 'react';
import { Asset, Venue } from './MarketIdentity.jsx';
import { money } from '../markets.js';

const examples = [
  { asset: 'BTC', long: 'lighter', short: 'reya', paid: 6, received: 48 },
  { asset: 'ETH', long: 'decibel', short: 'bullet', paid: 9, received: 40 },
  { asset: 'SOL', long: 'risex', short: 'bullet', paid: 12, received: 36 },
];

function FundingExample() {
  const [pair, select] = useState(examples[0]);
  const gap = pair.received - pair.paid;
  const rate = bps => '+' + (bps / 100).toFixed(2) + '%';
  return <div className="strategy-example">
    <div className="strategy-toolbar">
      <div role="group" aria-label="Example market">
        {examples.map(row => <button key={row.asset} type="button" aria-pressed={pair === row}
          onClick={() => select(row)}><Asset id={row.asset} /></button>)}
      </div>
      <small>7-day example</small>
    </div>
    <div className="funding-bars" key={pair.asset}>
      {[[pair.long, 'Long', pair.paid], [pair.short, 'Short', pair.received]].map(([venue, side, bps]) =>
        <div key={venue}>
          <div><Venue id={venue} /><span>{side}</span><strong className="number">{rate(bps)}</strong></div>
          <div className="rate-track"><div style={{ width: bps * 2 + '%' }} /></div>
        </div>)}
    </div>
    <div className="strategy-result" aria-live="polite">Funding gap before fees
      <strong className="positive number">{rate(gap)}</strong>
    </div>
  </div>;
}

const depth = [
  ['bid', 'M0 9H16V16H30V21H38V35H64V39H83V44H92V55H124V59H140V76H159V80H181V92H193V95H217V105H235V110'],
  ['ask', 'M0 6H13V15H39V22H51V38H70V41H96V53H104V57H128V63H138V74H166V83H177V88H199V98H212V101H235V110'],
];

function MakerExample() {
  const [distance, setDistance] = useState(12);
  const mid = 50000;
  const offset = mid * distance / 10000;
  return <div className="strategy-example">
    <div className="strategy-toolbar"><Asset id="BTC" /><small>Illustrative order book</small></div>
    <div className="maker-depth-demo">
      <div className="quote-values">
        <span>Buy<strong className="number positive">{money(mid - offset)}</strong></span>
        <span>Mid price<strong className="number">{money(mid)}</strong></span>
        <span>Sell<strong className="number negative">{money(mid + offset)}</strong></span>
      </div>
      <svg viewBox="0 0 500 120" preserveAspectRatio="none" aria-hidden="true">
        <path d="M0 35H500M0 75H500M0 110H500" stroke="#333" />
        <path d="M250 0V110" stroke="#888" strokeDasharray="3 5" />
        {depth.map(([side, path], i) => <g key={side} className={i ? 'negative' : 'positive'}
          transform={i ? 'translate(500 0) scale(-1 1)' : undefined}>
          <linearGradient id={'depth-' + side} x2="0" y2="1">
            <stop stopColor="currentColor" stopOpacity=".4" /><stop offset="1" stopColor="currentColor" stopOpacity=".04" />
          </linearGradient>
          <path d={path + 'H0Z'} fill={'url(#depth-' + side + ')'} />
          <path className="depth-outline" d={path} fill="none" stroke="currentColor" strokeWidth="2" pathLength="1" />
          <g transform={'translate(' + (250 - distance * 7) + ' 0)'}>
            <path d="M0 10V110" stroke="currentColor" strokeDasharray="4 3" />
            <circle cy="10" r="5" fill="currentColor" />
            <circle className="quote-pulse" cy="10" r="5" fill="currentColor" />
          </g>
        </g>)}
      </svg>
    </div>
    <label className="strategy-result">Distance from mid
      <input type="range" min="3" max="30" value={distance} aria-label="Distance from mid" aria-valuetext={distance + ' basis points'}
        onChange={e => setDistance(Number(e.target.value))} />
      <strong className="number">{distance} bps</strong>
    </label>
  </div>;
}

export function StrategyShowcase() {
  return <div className="strategy-showcase">
    <article className="strategy" id="funding-arbitrage">
      <h3>Funding Arbitrage</h3>
      <p>Go long on one venue and short on another. Switch assets below to compare the funding you’d pay and receive.</p>
      <FundingExample />
      <a className="button compact secondary" href="/app">Explore Funding Radar</a>
    </article>
    <article className="strategy" id="market-making">
      <h3>Market Making</h3>
      <p>Place buy and sell orders around the market price. Move the slider to see how far each quote sits from the midpoint.</p>
      <MakerExample />
      <a className="button compact" href="/app/market-making">Explore Market Making</a>
    </article>
  </div>;
}
