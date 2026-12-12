import { useEffect, useState } from 'react';
import { Asset, Venue } from '../../components/MarketIdentity.jsx';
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
  return <section className="terminal-panel positions-bots" aria-labelledby="positions-bots-title">
    <header className="position-head"><h2 id="positions-bots-title">Automatic bots</h2></header>
    {bots.map(bot => <article className="positions-bot" key={bot.id}>
      <div className="positions-bot-pair">
        <h3><Asset id={bot.asset} /></h3>
        <span className="positions-bot-venue"><span className="positive">Long</span> <Venue id={bot.long} /></span>
        <span className="positions-bot-venue"><span className="negative">Short</span> <Venue id={bot.short} /></span>
      </div>
      <div className="positions-bot-actions">
        <span className={'position-status ' + (bot.status === 'holding' ? 'positive' : bot.status === 'paused' ? 'negative' : '')}>
          {labels[bot.status] ?? bot.status}
        </span>
        {bot.nextAt != null && <button className="button secondary compact" disabled={Boolean(busy)}
          onClick={() => stop(bot.id)}>{busy === bot.id ? 'Stopping…' : 'Stop bot'}</button>}
      </div>
      {(bot.status === 'holding' || bot.status === 'waiting') && bot.nextAt != null &&
        <p>{bot.status === 'holding' ? 'Wind Down at ' : 'Next opening at '}{new Date(bot.nextAt).toLocaleString()}</p>}
      {bot.note && <p>{bot.note}</p>}
      {bot.status === 'stopped' && <p>Any open position can be closed from its position card.</p>}
    </article>)}
    {error && <p role="alert" className="notice">{error}</p>}
  </section>;
}
