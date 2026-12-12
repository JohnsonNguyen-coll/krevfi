import { Modal } from '../../components/Modal.jsx';
import { venueName } from '../../markets.js';

export function FundingChart({ row, start, end }) {
  const points = [row.long, row.short].map(market => {
    let cumulative = 0;
    const values = [[start, 0], ...market.events.map(event => [event.time, cumulative += event.rate])];
    return [...values, [end, cumulative]];
  });
  const values = points.flat().map(([, value]) => value);
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = max - min || 1;
  const path = rows => rows.map(([time, value], index) =>
    (index ? 'L' : 'M') + ((time - start) / (end - start) * 700) + ' ' + (116 - (value - min) / span * 98)).join(' ');
  return <section className="real-chart">
    <div className="chart-legend"><span>{venueName(row.short.venue)} cumulative</span><span>{venueName(row.long.venue)} cumulative</span></div>
    <svg viewBox="0 0 700 128" role="img" aria-label="Cumulative settled funding for the selected pair">
      <path d="M0 20H700 M0 52H700 M0 84H700 M0 116H700" stroke="var(--line-strong)" fill="none" />
      <path d={path(points[0])} stroke="#909cb4" fill="none" strokeWidth="2" />
      <path d={path(points[1])} stroke="var(--accent)" fill="none" strokeWidth="2" />
    </svg>
  </section>;
}

export function FundingChartDialog({ pair, row, start, end, error, onClose }) {
  return <Modal className="funding-chart-dialog" title={pair.asset + ' funding history'}
    subtitle={venueName(pair.long.venue) + ' long · ' + venueName(pair.short.venue) + ' short'} onClose={onClose}>
    {row ? <FundingChart row={row} start={start} end={end} />
      : <p className="notice" role="status">{error || 'Loading pair chart…'}</p>}
  </Modal>;
}
