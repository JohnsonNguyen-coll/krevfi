import { venues } from '../markets.js';
import { Venue } from './MarketIdentity.jsx';

const modules = [
  { id: 'market-making', title: 'Market Making', description: 'Quote both sides of an order book and manage inventory as orders fill.',
    terms: ['Two-sided quotes', 'Inventory controls'] },
  { id: 'yield', title: 'Yield', description: 'Evaluate yield opportunities alongside lockups, costs and the assets involved.',
    terms: ['Yield sources', 'Capital requirements'] },
  { id: 'rewards', title: 'Rewards', description: 'Track venue programs, eligibility and the activity each program counts.',
    terms: ['Venue programs', 'Eligibility'] },
];

const questions = [
  ['What is a funding rate?', 'A recurring payment between long and short perpetual positions. A positive rate generally means longs pay shorts. A negative rate reverses the direction.'],
  ['What does historical APR show?', 'It annualizes the funding difference over your selected past window on one leg’s notional. Fees, slippage and future changes in funding affect what a trade actually earns.'],
  ['What can happen if only one leg fills?', 'The pair may be exposed to the asset price until the other leg fills or you reduce the unmatched position. The Positions screen shows the status of each leg.'],
];

export function LandingSections() {
  return <>
    <section id="platform" className="landing-section product-section">
      <div className="container">
        <div className="section-intro"><p className="eyebrow">The platform</p><h2>One workspace for perp strategies.</h2></div>
        <div className="feature-grid">
          <article className="feature-card feature-primary">
            <div>
              <h3>Funding Arbitrage</h3>
              <p>Compare settled funding across venues, find candidate pairs and size the long and short legs together.</p>
              <a className="button secondary compact" href="/app">Explore Funding Radar</a>
            </div>
            <dl className="feature-flow">
              <div><dt>Research</dt><dd>Choose your date range</dd></div>
              <div><dt>Compare</dt><dd>Rank the funding gap and APR</dd></div>
              <div><dt>Review</dt><dd>Check size, fees and both venues</dd></div>
            </dl>
          </article>
          <div className="feature-secondary">
            {modules.map(module => <article className="feature-card" id={module.id} key={module.id}>
              <h3>{module.title}</h3><p>{module.description}</p>
              <ul className="feature-terms" aria-label={module.title + ' tools'}>{module.terms.map(term => <li key={term}>{term}</li>)}</ul>
            </article>)}
          </div>
        </div>
      </div>
    </section>
    <section id="venues" className="landing-section container venue-section">
      <div className="section-intro"><p className="eyebrow">Venue coverage</p><h2>Compare across markets.</h2>
        <p>See where each asset is listed and how much settled funding history is available. Trading coverage varies by venue.</p></div>
      <ul className="venue-directory">{venues.map(venue => <li key={venue.id}><Venue id={venue.id} /></li>)}</ul>
    </section>
    <section id="faq" className="landing-section faq-section">
      <div className="container faq-grid">
        <div className="section-intro"><p className="eyebrow">Funding essentials</p><h2>Before you open a pair.</h2></div>
        <div className="faq-list">{questions.map(([question, answer]) => <details key={question}>
          <summary>{question}</summary><p>{answer}</p>
        </details>)}</div>
      </div>
    </section>
    <section className="container landing-cta">
      <div><h2>Find your next funding pair.</h2><p>Start with an asset and a date range.</p></div>
      <a className="button" href="/app">Open App</a>
    </section>
  </>;
}
