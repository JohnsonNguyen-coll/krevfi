import { useEffect, useState } from 'react';
import { Asset, Venue } from '../components/MarketIdentity.jsx';
import { FundingPreviewChart } from '../components/FundingPreviewChart.jsx';
import MoltenMetal from '../vendor/react-bits/MoltenMetal.jsx';

const rows = [
  ['BTC', 'lighter', 'qfex', '+0.42%', '+21.90%'],
  ['ETH', 'decibel', 'bullet', '+0.31%', '+16.16%'],
  ['SOL', 'risex', 'bullet', '+0.24%', '+12.51%'],
  ['NVDA', 'qfex', 'tradexyz', '+0.16%', '+8.34%'],
];
const ticks = [...rows, ['TSLA', 'arcus', 'ondo', '+0.12%', '+6.26%'],
  ['AAPL', 'txflow', 'qfex', '+0.09%', '+4.69%']];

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
            <FundingPreviewChart />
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
