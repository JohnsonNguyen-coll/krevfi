import { useEffect, useState } from 'react';
import { money, percent, valueTone, venueName } from '../../markets.js';
import { projectFundingNet } from './projectFundingNet.js';
import { Venue } from '../../components/MarketIdentity.jsx';
import { Modal } from '../../components/Modal.jsx';

export function FundingEstimateForm({ initial, onEstimate }) {
  const [capital, setCapital] = useState(String(initial?.capital ?? 1000));
  const [hours, setHours] = useState(String(initial?.hours ?? 168));
  const [slippage, setSlippage] = useState(String(initial?.slippageBps ?? 25));
  return <form className="toolbar radar-estimate-form" onSubmit={event => {
      event.preventDefault();
      onEstimate({ capital: Number(capital), hours: Number(hours), slippageBps: Number(slippage) });
    }}>
      <label className="form-field"><span>Total capital (USD)</span>
        <input type="number" required min="2" max="200000" step="0.01" value={capital} onChange={event => setCapital(event.target.value)} />
      </label>
      <label className="form-field"><span>Hold time (hours)</span>
        <input type="number" required min="1" max="720" step="1" value={hours} onChange={event => setHours(event.target.value)} />
      </label>
      <label className="form-field"><span title="Applied separately to each fill">Max slippage (bps)</span>
        <input type="number" required min="1" max="200" step="1" value={slippage} onChange={event => setSlippage(event.target.value)} />
      </label>
      <button type="submit" className="button compact">Estimate net profit</button>
    </form>;
}

export function radarPairKey(row) {
  return [row.asset, row.long.venue, row.short.venue].join(':');
}

export function useRadarCosts(active, rows, scenario) {
  const [snapshot, setSnapshot] = useState(null);
  const keys = rows.map(radarPairKey).sort().join(',');
  const capital = scenario?.capital;
  const slippageBps = scenario?.slippageBps;
  const revision = scenario?.revision;
  useEffect(() => {
    if (!active || !capital || !keys) return;
    const controller = new AbortController();
    async function load() {
      const groups = Map.groupBy(keys.split(','), key => key.split(':')[0]);
      const estimates = await Promise.all([...groups].map(async ([asset, group]) => {
        const pairs = group.map(key => key.slice(asset.length + 1)).join(',');
        const params = new URLSearchParams({ asset, pairs, capital, slippageBps });
        try {
          const response = await fetch('/api/trading/radar-costs?' + params, { signal: controller.signal });
          if (!response.ok) throw new Error();
          const { estimates } = await response.json();
          return estimates.map(([pair, cost]) => [asset + ':' + pair, cost]);
        } catch {
          return group.map(key => [key, { error: 'Cost estimate unavailable.' }]);
        }
      }));
      if (!controller.signal.aborted) setSnapshot({ keys, capital, slippageBps, revision, estimates: new Map(estimates.flat()) });
    }
    void load();
    return () => controller.abort();
  }, [active, keys, capital, slippageBps, revision]);
  return snapshot?.keys === keys && snapshot.capital === capital && snapshot.slippageBps === slippageBps
    && snapshot.revision === revision ? snapshot.estimates : null;
}

export function netEstimate(cost, row, scenario, feeOverrides) {
  if (!cost || cost.error || !scenario) return null;
  const rates = cost.legs.map(({ venue, takerRate }) => {
    const override = feeOverrides?.[venue];
    if (override == null || override.trim() === '') return takerRate;
    const bps = Number(override);
    return Number.isFinite(bps) && bps >= 0 && bps <= 100 ? bps / 10_000 : null;
  });
  return projectFundingNet(cost, row, scenario, rates);
}

function NetValue({ net, capital }) {
  return net == null ? <>Enter taker fees</> : <>{money(net)} <small>{percent(net / capital)}</small></>;
}

export function FundingNetEstimate({ cost, scenario, estimate, pair, onOpen }) {
  if (!scenario) return <span className="muted">—</span>;
  if (!cost) return <span className="muted">Estimating…</span>;
  if (cost.error) return <span className="muted">{cost.error}</span>;

  const net = estimate.net;
  const context = pair.asset + ' · ' + venueName(pair.long.venue) + ' / ' + venueName(pair.short.venue);
  return <button type="button" aria-haspopup="dialog" onClick={onOpen}
    aria-label={(net == null ? 'Enter taker fees' : 'Breakdown for ' + money(net) + ' estimated net profit') + ' · ' + context}
    className={'radar-net-trigger ' + (net == null ? 'muted' : 'number ' + valueTone(net))}>
    <NetValue net={net} capital={scenario.capital} />
  </button>;
}

export function FundingNetDialog({ cost, scenario, estimate, pair, feeOverrides, onFeeChange, onClose }) {
  const { funding, fundingFees, spread, slippage, venueFees, net, entryGap } = estimate;

  return <Modal className="radar-net-dialog" title={pair.asset + ' profit breakdown'}
    subtitle={venueName(pair.long.venue) + ' long · ' + venueName(pair.short.venue) + ' short'} onClose={onClose}>
    <div className="radar-net-body">
      <div className="radar-net-total">
        <span>Est. net profit</span>
        <strong className={net == null ? 'muted' : 'number ' + valueTone(net)}><NetValue net={net} capital={scenario.capital} /></strong>
      </div>
      <dl>
        <dt>Funding</dt><dd>{money(funding)}</dd>
        {fundingFees > 0 && <><dt>Funding fees</dt><dd>{money(fundingFees)}</dd></>}
        <dt>Venue fees · four fills</dt><dd>{venueFees == null ? '—' : money(venueFees)}</dd>
        <dt>Bid–ask spread</dt><dd>{money(spread)}</dd>
        <dt>Depth slippage</dt><dd>{money(slippage)}</dd>
        <dt>Krevfi fee · four fills</dt><dd>{money(cost.platformFee)}</dd>
      </dl>
      <div className="radar-fee-inputs">
        {cost.legs.map(leg => <label className="form-field" key={leg.venue}>
          <span><Venue id={leg.venue} /> taker bps</span>
          <input type="number" min="0" max="100" step="0.01"
            placeholder={leg.takerRate == null ? 'Enter fee' : String(Number((leg.takerRate * 10_000).toFixed(4)))}
            value={feeOverrides?.[leg.venue] ?? ''}
            onChange={event => onFeeChange(leg.venue, event.target.value)} />
        </label>)}
      </div>
      <small>Entry price gap {money(entryGap)} · Book snapshot {new Date(cost.asOf).toLocaleTimeString()} · {scenario.hours}h hold</small>
    </div>
  </Modal>;
}
