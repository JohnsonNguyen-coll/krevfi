import { useId, useState } from 'react';

const questions = [
  ['What is a funding rate?', 'A recurring payment between long and short perpetual positions. A positive rate generally means longs pay shorts. A negative rate reverses the direction.'],
  ['What does historical APR show?', 'It annualizes the funding difference over your selected past window on one leg’s notional. Fees, slippage and future changes in funding affect what a trade actually earns.'],
  ['What can happen if only one leg fills?', 'The pair may be exposed to the asset price until the other leg fills or you reduce the unmatched position. The Positions screen shows the status of each leg.'],
  ['How does market making work?', 'The bot posts buy and sell orders around the midpoint. Either side can fill first, leaving you exposed to price changes. You can set an inventory limit and a session loss threshold.'],
  ['What happens when I stop a maker session?', 'The bot requests cancellation of its open quotes. Filled positions stay open by default. If you enable Auto Wind Down, it attempts a reduce-only exit within your slippage limit. Check the venue for any remaining orders or positions.'],
];

function FaqQuestion({ question, answer }) {
  const [expanded, setExpanded] = useState(false);
  const id = useId();
  return <div className="faq-item" data-expanded={expanded}>
    <h3><button type="button" className="faq-question" aria-expanded={expanded} aria-controls={id}
      onClick={() => setExpanded(open => !open)}>
      {question}<span className="faq-indicator" aria-hidden="true" />
    </button></h3>
    <div className="faq-answer" id={id} inert={!expanded}>
      <div><p>{answer}</p></div>
    </div>
  </div>;
}

export function LandingFaq() {
  return <section id="faq" className="landing-section faq-section">
    <div className="container faq-grid">
      <div className="section-intro"><p className="eyebrow">Trading essentials</p><h2>Before you trade.</h2></div>
      <div className="faq-list">
        {questions.map(([question, answer]) => <FaqQuestion key={question} question={question} answer={answer} />)}
      </div>
    </div>
  </section>;
}
