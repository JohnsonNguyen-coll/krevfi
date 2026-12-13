import './venueConnection.css';
import { useState } from 'react';
import { useTrading } from './TradingSession.jsx';
import { ReyaConnection } from './ReyaConnection.jsx';

const credentialsByVenue = {
  lighter: {
    help: 'Create a separate trading API key on Lighter Core. Enter the two indices and the generated API private key.',
    fields: [['accountIndex', 'Lighter account index'], ['keyIndex', 'API key index'], ['apiPrivateKey', 'Lighter API private key', 'password']],
  },
  reya: {},
  ondo: {
    help: 'In Ondo Perps, open API Keys and add a key with Trade permission. Leave Transfer disabled.',
    fields: [['keyId', 'Ondo API Key ID'], ['apiSecret', 'Ondo API Secret', 'password']],
  },
  bullet: {
    help: 'Register a separate Ed25519 delegate in Bullet first. Enter its 32-byte hex seed and the main account address it can trade for.',
    fields: [['ownerAddress', 'Bullet main account address'], ['delegateSeed', 'Bullet delegate seed (64 hex characters)', 'password']],
  },
  decibel: {
    help: 'Copy the address from the Subaccounts section in Decibel Accounts. Use a separate API wallet authorized for this subaccount. Keep APT in the API wallet for gas.',
    fields: [['subaccount', 'Decibel subaccount address'], ['apiWalletKey', 'Decibel API wallet key', 'password']],
  },
  qfex: { help: 'Use a primary-account API key with Execute orders, View orders, View positions and View balance permissions.', fields: [['publicKey', 'API public key'], ['secret', 'API secret', 'password']] },
  tradexyz: { help: 'Authorize a named Hyperliquid API wallet and enter its separate key.', fields: [['account', 'Trading account address'], ['agentKey', 'API wallet key', 'password']] },
  arcus: { help: 'Register a trade-only Ed25519 key with Arcus. The account must have Arcus trading access.', fields: [['address', 'Arcus wallet address'], ['accountIndex', 'Subaccount index', 'text', '0'], ['seed', 'Ed25519 trading key', 'password']] },
  txflow: { help: 'Approve a TxFlow trading agent for your wallet first.', fields: [['account', 'TxFlow wallet address'], ['agentKey', 'TxFlow agent key', 'password']] },
  risex: { help: 'Register a separate session signer with RISEx before connecting it here.', fields: [['account', 'RISEx wallet address'], ['agentKey', 'RISEx session key', 'password']] },
};

function DecibelLookup({ onSelect, disabled }) {
  const { request } = useTrading();
  const [owner, setOwner] = useState('');
  const [accounts, setAccounts] = useState([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  async function find(event) {
    event.preventDefault();
    setBusy(true);
    setAccounts([]);
    setError('');
    try {
      const data = await request('decibel-subaccounts', { owner: owner.trim() });
      setAccounts(data.accounts);
      if (!data.accounts.length) setError('No active subaccounts found. Copy an address from Accounts → Subaccounts in Decibel.');
    } catch (failure) { setError(failure.message); }
    finally { setBusy(false); }
  }
  return <details className="decibel-lookup">
    <summary>Find my subaccount</summary>
    <form onSubmit={find} autoComplete="off">
      <label className="form-field"><span>Subaccount or Aptos owner address</span>
        <input required disabled={busy || disabled} placeholder="0x…" value={owner} spellCheck={false}
          onChange={event => { setOwner(event.target.value); setAccounts([]); setError(''); }} /></label>
      <button className="button secondary compact" disabled={busy || disabled}>{busy ? 'Checking…' : 'Find subaccounts'}</button>
      {error && <p className="venue-connection-note negative" role="alert">{error}</p>}
      {accounts.map(({ address, primary }) => <button type="button" key={address} className="chip"
        disabled={disabled} onClick={event => {
          onSelect(address);
          event.currentTarget.closest('details').open = false;
        }}>{primary ? 'Use primary' : 'Use subaccount'} · {address}</button>)}
    </form>
  </details>;
}

export function VenueConnection({ venue }) {
  const { config, authenticated, account, request, reload, login, ready } = useTrading();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [subaccount, setSubaccount] = useState('');
  if (!config?.venues) return null;
  const schema = credentialsByVenue[venue];
  if (venue === 'decibel' && !config.venues.includes(venue)) return <div className="venue-credential-preview">
    <p className="venue-connection-note">{config.network === 'mainnet' ? 'Decibel trading needs a server API key.' : 'Decibel trading is available on mainnet.'}</p>
    <a href="https://app.decibel.trade/api" target="_blank" rel="noreferrer">Open Decibel API settings</a>
  </div>;
  if (!schema || !config.venues.includes(venue)) return <p className="venue-connection-note">Funding data only · No trading connection available</p>;
  if (!config.configured) return null;
  if (!authenticated) return <button className="button secondary compact venue-sign-in" type="button"
    disabled={!ready} onClick={login}>Sign in to connect</button>;
  const connected = account.connections.includes(venue);

  async function submit(event) {
    event.preventDefault();
    const form = event.currentTarget;
    const credentials = Object.fromEntries(new FormData(form).entries());
    setBusy(true);
    setError('');
    try {
      await request('connect', { venue, ...credentials });
      if (form.isConnected) form.reset();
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
    {connected ? <div className="venue-connected"><span className="positive">Connected</span>
      <button className="button secondary compact" disabled={busy} onClick={disconnect}>Disconnect</button></div>
      : <div className="venue-connection-reveal">
        {venue === 'decibel' && !subaccount.trim() && <DecibelLookup disabled={busy} onSelect={address => { setError(''); setSubaccount(address); }} />}
        {venue === 'reya' ? <ReyaConnection /> : <form className="connection-form" autoComplete="off" onSubmit={submit}>
      {schema.fields.map(([name, label, type = 'text', defaultValue]) => <label className="form-field" key={name}>
        <span>{label}</span><input required type={type} name={name} disabled={busy}
          {...(name === 'subaccount' ? { value: subaccount, onChange: event => { setSubaccount(event.target.value); setError(''); },
            placeholder: 'Accounts → Subaccounts' } : { defaultValue })}
          autoCapitalize="none" spellCheck={false} autoComplete={type === 'password' ? 'new-password' : 'off'} />
      </label>)}
      <button className="button compact" disabled={busy}>{busy ? 'Verifying…' : 'Verify & connect'}</button>
      <p className="venue-connection-note">{schema.help}
        {venue === 'decibel' && <> <a href="https://app.decibel.trade/api" target="_blank" rel="noreferrer">Decibel API settings</a></>}
      </p>
    </form>}
      </div>}
    {error && <p className="notice" role="alert">{error}</p>}
  </div>;
}
