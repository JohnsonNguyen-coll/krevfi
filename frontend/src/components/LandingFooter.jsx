import { BrandLink } from './BrandLink.jsx';

export function LandingFooter() {
  return <footer className="landing-footer">
    <div className="container footer-inner">
      <div className="footer-brand">
        <BrandLink />
        <p>Funding research and pair trading across perpetual markets.</p>
      </div>
      <nav className="footer-nav" aria-label="Platform">
        <h2>Platform</h2>
        <a href="/app">Funding Arbitrage</a>
        <a href="#market-making">Market Making</a>
        <a href="#yield">Yield</a>
        <a href="#rewards">Rewards</a>
      </nav>
      <nav className="footer-nav" aria-label="Explore">
        <h2>Explore</h2>
        <a href="#how-it-works">How it works</a>
        <a href="#venues">Venue coverage</a>
        <a href="#faq">Funding essentials</a>
        <a href="/app#positions">Positions</a>
      </nav>
    </div>
    <div className="container footer-bottom"><span>© {new Date().getFullYear()} Krevfi</span><a href="/app">Open App</a></div>
  </footer>;
}
