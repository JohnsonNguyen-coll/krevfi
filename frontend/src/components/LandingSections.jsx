import { StrategyShowcase } from './StrategyShowcase.jsx';
import { venues } from '../markets.js';
import { Venue } from './MarketIdentity.jsx';
import { LandingFaq } from './LandingFaq.jsx';

const modules = [
  { id: 'yield', title: 'Yield', description: 'Evaluate yield opportunities alongside lockups, costs and the assets involved.',
    terms: ['Yield sources', 'Capital requirements'] },
  { id: 'rewards', title: 'Rewards', description: 'Track venue programs, eligibility and the activity each program counts.',
    terms: ['Venue programs', 'Eligibility'] },
];

export function LandingSections() {
  return <>
    <section id="platform" className="landing-section product-section">
      <div className="container">
        <div className="section-intro"><p className="eyebrow">The platform</p><h2>One workspace for perp strategies.</h2></div>
        <StrategyShowcase />
        <div className="feature-secondary">
          {modules.map(module => <article className="feature-card" id={module.id} key={module.id}>
            <h3>{module.title}</h3><p>{module.description}</p>
            <ul className="feature-terms" aria-label={module.title + ' tools'}>{module.terms.map(term => <li key={term}>{term}</li>)}</ul>
          </article>)}
        </div>
      </div>
    </section>
    <section id="venues" className="landing-section container venue-section">
      <div className="section-intro"><p className="eyebrow">Venue coverage</p><h2>Compare across markets.</h2>
        <p>See where each asset is listed and how much settled funding history is available. Trading coverage varies by venue.</p></div>
      <ul className="venue-directory">{venues.map(venue => <li key={venue.id}><Venue id={venue.id} /></li>)}</ul>
    </section>
    <LandingFaq />
    <section className="container landing-cta">
      <div><h2>Find your next funding pair.</h2><p>Start with an asset and a date range.</p></div>
      <a className="button" href="/app">Open App</a>
    </section>
  </>;
}
