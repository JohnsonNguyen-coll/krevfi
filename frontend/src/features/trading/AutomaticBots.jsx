import { useEffect, useState } from 'react';
import { venueName } from '../../markets.js';
import { useTrading } from './TradingSession.jsx';

const labels = { opening: 'Opening', holding: 'Holding', closing: 'Closing', waiting: 'Waiting to reopen', paused: 'Paused', stopped: 'Stopped' };

export function AutomaticBots() {
  const { request, reload } = useTrading();
  const [bots, setBots] = useState([]);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [updated, setUpdated] = useState(0);

  useEffect(() => {
    let timer, stopped = false;
    let previous;
    async function refresh() {
      try {
        const { bots: rows } = await request('bots');
        if (stopped) return;
        setBots(rows);
        const current = JSON.stringify(rows);
        if (previous && previous !== current) await reload().catch(() => {});
        previous = current;
        if (!stopped && rows.some(bot => bot.nextAt != null)) timer = setTimeout(refresh, 5_000);
      } catch {
        if (!stopped) timer = setTimeout(refresh, 5_000);
      }
    }
    void refresh();
    return () => { stopped = true; clearTimeout(timer); };
  }, [request, reload, updated]);

  async function stop(id) {
    setBusy(id);
    setError('');
    try {
      const bot = await request('bot-stop', { id });
      setBots(rows => rows.map(row => row.id === id ? bot : row));
      setUpdated(value => value + 1);
    } catch (failure) {
      setError(failure.message);
    } finally {
      setBusy('');
    }
  }

  if (!bots.length) return null;
  return <section className="terminal-panel position-card">
    <div className="toolbar position-head"><h2>Automatic bots</h2></div>
    {bots.map(bot => <div className="leg" key={bot.id}>
      <div className="toolbar">
        <strong>{bot.asset} · Long {venueName(bot.long)} · Short {venueName(bot.short)}</strong>
        <span>{labels[bot.status]}</span>
        {bot.nextAt != null && <button className="button secondary compact" disabled={Boolean(busy)}
          onClick={() => stop(bot.id)}>{busy === bot.id ? 'Stopping…' : 'Stop bot'}</button>}
      </div>
      {(bot.status === 'holding' || bot.status === 'waiting') &&
        <p className="notice">{bot.status === 'holding' ? 'Wind Down at ' : 'Next opening at '}{new Date(bot.nextAt).toLocaleString()}</p>}
      {bot.note && <p className="notice">{bot.note}</p>}
      {bot.status === 'stopped' && <p className="notice">Any open position can be closed from its position card.</p>}
    </div>)}
    {error && <p role="alert" className="notice">{error}</p>}
  </section>;
}
