import { useState } from 'react';
import { venueName } from '../../markets.js';
import { useTrading } from './TradingSession.jsx';

export function VenueConnection({ venue }) {
  const { config, authenticated, account, request, reload } = useTrading();
  const [expanded, setExpanded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  if (!config?.configured || !authenticated) return null;
  if (!config.venues.includes(venue)) return <span className="notice">Trading integration unavailable</span>;
  const connected = account.connections.includes(venue);
  const qfex = venue === 'qfex';

  async function submit(event) {
    event.preventDefault();
    const form = event.currentTarget;
    const credentials = Object.fromEntries(new FormData(form).entries());
    setBusy(true);
    setError('');
    try {
      await request('connect', { venue, ...credentials });
      form.reset();
      setExpanded(false);
      await reload();
    } catch (failure) { setError(failure.message); }
    finally { setBusy(false); }
  }

  async function disconnect() {
    setError('');
    setBusy(true);
    try { await request('disconnect', { venue }); await reload(); }
    catch (failure) { setError(failure.message); }
    finally { setBusy(false); }
  }

  return <div className="venue-connection">
    {connected ? <div className="toolbar"><span>Connected</span>
      <button className="button secondary compact" disabled={busy} onClick={disconnect}>Disconnect</button></div>
      : <button className="button secondary compact" onClick={() => setExpanded(value => !value)} aria-expanded={expanded}>
        {expanded ? 'Hide connection form' : 'Connect ' + venueName(venue)}</button>}
    {expanded && !connected && <form className="connection-form" autoComplete="off" onSubmit={submit}>
      <p className="notice">{qfex
        ? 'Use a primary-account API key with Execute orders, View orders, View positions and View balance permissions.'
        : 'Authorize a named Hyperliquid API wallet. Enter its separate key and your trading account address.'}</p>
      <label className="form-field"><span>{qfex ? 'API public key' : 'Trading account address'}</span>
        <input required name={qfex ? 'publicKey' : 'account'} autoCapitalize="none" spellCheck={false} /></label>
      <label className="form-field"><span>{qfex ? 'API secret' : 'API wallet key'}</span>
        <input required type="password" name={qfex ? 'secret' : 'agentKey'} autoComplete="new-password" /></label>
      <button className="button compact" disabled={busy}>{busy ? 'Verifying…' : 'Save connection'}</button>
    </form>}
    {error && <p className="notice" role="alert">{error}</p>}
  </div>;
}
