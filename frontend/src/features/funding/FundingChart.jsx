import { useEffect, useId, useRef } from 'react';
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
      <path d="M0 20H700 M0 52H700 M0 84H700 M0 116H700" stroke="#393034" fill="none" />
      <path d={path(points[0])} stroke="#909cb4" fill="none" strokeWidth="2" />
      <path d={path(points[1])} stroke="#ffad78" fill="none" strokeWidth="2" />
    </svg>
  </section>;
}

export function FundingChartDialog({ pair, row, start, end, error, onClose }) {
  const dialog = useRef(null);
  const titleId = useId();

  useEffect(() => {
    const element = dialog.current;
    element.showModal();
    return () => element.close();
  }, []);

  return <dialog className="funding-chart-dialog" ref={dialog} aria-labelledby={titleId}
    onCancel={event => { event.preventDefault(); onClose(); }}
    onClick={event => { if (event.target === event.currentTarget) onClose(); }}>
    <div className="funding-chart-dialog-body">
      <header>
        <div>
          <h2 id={titleId}>{pair.asset} funding history</h2>
          <p>{venueName(pair.long.venue)} long · {venueName(pair.short.venue)} short</p>
        </div>
        <button className="button secondary compact" type="button" autoFocus onClick={onClose}>Close</button>
      </header>
      {row ? <FundingChart row={row} start={start} end={end} />
        : <p className="notice" role="status">{error || 'Loading pair chart…'}</p>}
    </div>
  </dialog>;
}
