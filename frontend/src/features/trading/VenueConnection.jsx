import { useState } from 'react';
import { venueName } from '../../markets.js';
import { useTrading } from './TradingSession.jsx';

const credentialsByVenue = {
  qfex: { help: 'Use a primary-account API key with Execute orders, View orders, View positions and View balance permissions.', fields: [['publicKey', 'API public key'], ['secret', 'API secret', 'password']] },
  tradexyz: { help: 'Authorize a named Hyperliquid API wallet and enter its separate key.', fields: [['account', 'Trading account address'], ['agentKey', 'API wallet key', 'password']] },
  arcus: { help: 'Register a trade-only Ed25519 key with Arcus. The account must have Arcus trading access.', fields: [['address', 'Arcus wallet address'], ['accountIndex', 'Subaccount index', 'text', '0'], ['seed', 'Ed25519 trading key', 'password']] },
  txflow: { help: 'Approve a TxFlow trading agent for your wallet first.', fields: [['account', 'TxFlow wallet address'], ['agentKey', 'TxFlow agent key', 'password']] },
  risex: { help: 'Register a separate session signer with RISEx before connecting it here.', fields: [['account', 'RISEx wallet address'], ['agentKey', 'RISEx session key', 'password']] },
};

export function VenueConnection({ venue }) {
  const { config, authenticated, account, request, reload } = useTrading();
  const [expanded, setExpanded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  if (!config?.venues) return null;
  const schema = credentialsByVenue[venue];
  if (!schema || !config.venues.includes(venue)) return <span className="notice">Funding data only</span>;
  if (!config.configured || !authenticated) return null;
  const connected = account.connections.includes(venue);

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
      <p className="notice">{schema.help}</p>
      {schema.fields.map(([name, label, type = 'text', defaultValue]) => <label className="form-field" key={name}>
        <span>{label}</span><input required type={type} name={name} defaultValue={defaultValue}
          autoCapitalize="none" spellCheck={false} autoComplete={type === 'password' ? 'new-password' : 'off'} />
      </label>)}
      <button className="button compact" disabled={busy}>{busy ? 'Verifying…' : 'Save connection'}</button>
    </form>}
    {error && <p className="notice" role="alert">{error}</p>}
  </div>;
}
