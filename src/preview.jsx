import React, { useEffect, useState } from 'react';
import { assetInfo, venues } from './markets.js';
import MoltenMetal from './vendor/react-bits/MoltenMetal.jsx';

const rows = [
  ['BTC', 'lighter', 'qfex', '+0.42%', '+21.90%'],
  ['ETH', 'decibel', 'bullet', '+0.31%', '+16.16%'],
  ['SOL', 'risex', 'bullet', '+0.24%', '+12.51%'],
  ['NVDA', 'qfex', 'tradexyz', '+0.16%', '+8.34%'],
];
const ticks = [...rows, ['TSLA', 'arcus', 'ondo', '+0.12%', '+6.26%'],
  ['AAPL', 'txflow', 'qfex', '+0.09%', '+4.69%']];

export function Asset({ id, full = false }) {
  const asset = assetInfo(id);
  return <span className="asset">
    {asset.logo && <img src={asset.logo} alt="" width="24" height="24"
      onError={event => event.currentTarget.hidden = true} />}
    <span className="asset-symbol">{asset.id}</span>
    {full && <span className="asset-name">{asset.name}</span>}
  </span>;
}

export function Venue({ id }) {
  const venue = venues.find(row => row.id === id);
  return <span className="venue-name">{venue?.logo && <img src={venue.logo} alt="" width="16" height="16" />}{venue?.name ?? id}</span>;
}

export function PreviewChart() {
  return <svg className="preview-chart" viewBox="0 0 568 149" role="img" aria-label="Illustrative chart of cumulative Long and Short funding">
    <defs>
      <linearGradient id="chart-fill" x1="0" y1="0" x2="0" y2="1">
        <stop stopColor="#ff9a54" stopOpacity=".32" /><stop offset="1" stopColor="#ff9a54" stopOpacity="0" />
      </linearGradient>
    </defs>
    <g stroke="#2a2725" strokeWidth="1"><path d="M0 33H568 M0 64H568 M0 95H568 M0 126H568" /></g>
    <path fill="url(#chart-fill)" d="M0 113L25 104 50 109 78 91 102 98 126 95 152 75 178 80 198 69 224 78 251 57 276 65 303 46 330 50 356 63 385 41 412 46 439 30 465 34 490 23 518 31 543 19 568 12V126H0Z" />
    <path className="chart-line" pathLength="1" fill="none" stroke="#ffad72" strokeWidth="2" d="M0 113L25 104 50 109 78 91 102 98 126 95 152 75 178 80 198 69 224 78 251 57 276 65 303 46 330 50 356 63 385 41 412 46 439 30 465 34 490 23 518 31 543 19 568 12" />
    <path fill="none" stroke="#909cb4" strokeWidth="1.5" d="M0 117L25 119 50 103 78 109 102 105 126 113 152 98 178 103 198 97 224 102 251 88 276 99 303 92 330 81 356 85 385 75 412 84 439 79 465 72 490 78 518 70 543 76 568 67" />
    <g fill="#989392" fontSize="10" fontFamily="monospace"><text x="0" y="145">MON</text><text x="272" y="145">THU</text><text x="543" y="145">SUN</text></g>
  </svg>;
}

export function Landing() {
  const [motion, setMotion] = useState(false);
  useEffect(() => {
    const preference = window.matchMedia('(prefers-reduced-motion: reduce)');
    const update = () => setMotion(!preference.matches);
    update();
    preference.addEventListener('change', update);
    return () => preference.removeEventListener('change', update);
  }, []);
  return <>
    <header className="topbar"><div className="topbar-inner">
      <a className="wordmark" href="/">KREVFI<span>.</span></a>
      <nav className="landing-nav" aria-label="Main navigation"><a href="#how-it-works">How it works</a><a className="button compact" href="/app">Open App</a></nav>
    </div></header>
    <main>
      <section className="hero">
        <div className="hero-glow" aria-hidden="true" />
        {motion && <div className="hero-metal" aria-hidden="true"><MoltenMetal colors={['#5e2016', '#d96432', '#ffb77d']}
          coreColor="#ffcb96" speed={0.18} brightness={0.82} opacity={0.65} mouseInteraction={false} flareOnClick={false} dpr={1} /></div>}
        <div className="hero-grid container">
          <div className="hero-copy">
            <p className="eyebrow">Cross-venue funding arbitrage</p>
            <h1>Find the<br /><em>funding gap.</em></h1>
            <p className="lede">Compare funding across venues, see what fees take out, and build both sides of a trade in one place.</p>
            <a className="button" href="/app">Open App</a>
          </div>
          <div className="preview-panel">
            <div className="preview-header"><div><span className="eyebrow">Funding Radar</span><h2>BTC funding spread</h2></div><span className="badge">Preview</span></div>
            <div className="chart-legend"><span>Short funding</span><span>Long funding</span><strong>+21.90% <small>APR</small></strong></div>
            <PreviewChart />
            <div className="preview-table-wrap"><table className="preview-table"><thead><tr><th>Asset</th><th>Long</th><th>Short</th><th>7D spread</th><th>APR</th></tr></thead>
              <tbody>{rows.map(([asset, long, short, spread, apr]) => <tr key={asset}><td><Asset id={asset} /></td><td><Venue id={long} /></td><td><Venue id={short} /></td><td className="number">{spread}</td><td className="number positive">{apr}</td></tr>)}</tbody>
            </table></div>
          </div>
        </div>
      </section>
      <section className="ticker" aria-label="Illustrative market ticker">
        <span className="ticker-label">Market preview</span>
        <div className="ticker-window"><div className="ticker-track">
          {[0, 1].map(copy => <div className="ticker-set" key={copy} aria-hidden={copy === 1 ? true : undefined}>
            {ticks.map(([id, long, short, , apr]) => <span className="tick" key={id}><Asset id={id} /><span className="ticker-pair"><Venue id={long} /> / <Venue id={short} /></span><strong>{apr}</strong></span>)}
          </div>)}
        </div></div>
      </section>
      <section id="how-it-works" className="workflow container">
        <p className="eyebrow">From research to execution</p>
        <h2>Both sides in view.</h2>
        <div className="workflow-grid">
          <article><h3>Find the spread</h3><p>Choose a time range and compare settled funding for compatible markets across venues.</p></article>
          <article><h3>Check the cost</h3><p>Size both legs together and review estimated execution costs and fees before opening.</p></article>
          <article><h3>Track the pair</h3><p>See each leg separately, including fills, funding, and any exposure left unmatched.</p></article>
        </div>
      </section>
    </main>
    <footer className="footer container"><a className="wordmark" href="/">KREVFI<span>.</span></a><a href="/app">Open App</a></footer>
  </>;
}
