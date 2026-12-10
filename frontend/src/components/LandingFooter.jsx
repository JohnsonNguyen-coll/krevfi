import { BrandLink } from './BrandLink.jsx';

export function LandingFooter() {
  return <footer className="landing-footer">
    <div className="container footer-inner">
      <div className="footer-brand">
        <BrandLink />
        <p>Cross-venue funding arbitrage.</p>
      </div>
      <nav className="footer-nav" aria-label="Footer navigation">
        <a href="#how-it-works">How it works</a>
        <a href="/app">Funding Radar</a>
        <a href="/app#positions">Positions</a>
      </nav>
      <a className="button compact" href="/app">Open App</a>
    </div>
  </footer>;
}
