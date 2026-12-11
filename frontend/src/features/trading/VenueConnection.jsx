import { useState } from 'react';
import { venueName } from '../../markets.js';
import { useTrading } from './TradingSession.jsx';

const credentialsByVenue = {
  lighter: {
    credential: 'Account index + API key index + API private key',
    help: 'Create a separate trading API key on Lighter Core. Enter the two indices and the generated API private key.',
    fields: [['accountIndex', 'Lighter account index'], ['keyIndex', 'API key index'], ['apiPrivateKey', 'Lighter API private key', 'password']],
  },
  reya: {
    credential: 'Reya account + authorized signer',
    help: 'Generate a signer here, then authorize its public address in Reya API settings using your owner wallet.',
    fields: [['ownerWallet', 'Reya owner wallet address'], ['accountId', 'Reya perp account ID']],
  },
  ondo: {
    credential: 'Ondo API Key ID + API Secret',
    help: 'In Ondo Perps, open API Keys and add a key with Trade permission. Leave Transfer disabled.',
    fields: [['keyId', 'Ondo API Key ID'], ['apiSecret', 'Ondo API Secret', 'password']],
  },
  bullet: {
    credential: 'Bullet main address + delegate seed',
    help: 'Register a separate Ed25519 delegate in Bullet first. Enter its 32-byte hex seed and the main account address it can trade for.',
    fields: [['ownerAddress', 'Bullet main account address'], ['delegateSeed', 'Bullet delegate seed (64 hex characters)', 'password']],
  },
  decibel: {
    credential: 'Decibel subaccount + API wallet key',
    help: 'Create a separate API wallet on Decibel and authorize it to trade perps on your subaccount. Your API wallet must have APT for transaction fees.',
    fields: [['subaccount', 'Decibel subaccount address'], ['apiWalletKey', 'Decibel API wallet key', 'password']],
  },
  qfex: { credential: 'API public key + secret', help: 'Use a primary-account API key with Execute orders, View orders, View positions and View balance permissions.', fields: [['publicKey', 'API public key'], ['secret', 'API secret', 'password']] },
  tradexyz: { credential: 'Trading address + API wallet key', help: 'Authorize a named Hyperliquid API wallet and enter its separate key.', fields: [['account', 'Trading account address'], ['agentKey', 'API wallet key', 'password']] },
  arcus: { credential: 'Wallet address + subaccount + Ed25519 key', help: 'Register a trade-only Ed25519 key with Arcus. The account must have Arcus trading access.', fields: [['address', 'Arcus wallet address'], ['accountIndex', 'Subaccount index', 'text', '0'], ['seed', 'Ed25519 trading key', 'password']] },
  txflow: { credential: 'Wallet address + trading agent key', help: 'Approve a TxFlow trading agent for your wallet first.', fields: [['account', 'TxFlow wallet address'], ['agentKey', 'TxFlow agent key', 'password']] },
  risex: { credential: 'Wallet address + session signer key', help: 'Register a separate session signer with RISEx before connecting it here.', fields: [['account', 'RISEx wallet address'], ['agentKey', 'RISEx session key', 'password']] },
};

export function VenueConnection({ venue }) {
  const { config, authenticated, account, request, reload, login, ready } = useTrading();
  const [expanded, setExpanded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [signerAddress, setSignerAddress] = useState('');
  if (!config?.venues) return null;
  const schema = credentialsByVenue[venue];
  if (venue === 'decibel' && !config.venues.includes(venue)) return <div className="venue-credential-preview">
    <p className="venue-connection-note">{schema.credential}</p>
    <p className="venue-connection-note">{config.network === 'mainnet' ? 'Decibel trading needs a server API key.' : 'Decibel trading is available on mainnet.'}</p>
    <a href="https://app.decibel.trade/api" target="_blank" rel="noreferrer">Open Decibel API settings</a>
  </div>;
  if (!schema || !config.venues.includes(venue)) return <p className="venue-connection-note">Funding data only · No trading connection available</p>;
  if (!config.configured || !authenticated) return <div className="venue-credential-preview">
    <p className="venue-connection-note">{schema.credential}</p>
    {config.configured && <button className="button secondary compact" type="button" disabled={!ready} onClick={login}>Sign in to connect</button>}
  </div>;
  const connected = account.connections.includes(venue);

  async function generateSigner() {
    setBusy(true);
    setError('');
    try { setSignerAddress((await request('reya-signer', {})).address); }
    catch (failure) { setError(failure.message); }
    finally { setBusy(false); }
  }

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
      setSignerAddress('');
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
      : <div className="venue-credential-preview">
        <p className="venue-connection-note">{schema.credential}</p>
        <button className="button secondary compact" type="button" onClick={() => setExpanded(value => !value)} aria-expanded={expanded}>
          {expanded ? 'Hide connection form' : 'Connect ' + venueName(venue)}</button>
      </div>}
    {expanded && !connected && <form className="connection-form" autoComplete="off" onSubmit={submit}>
      <p className="notice">{schema.help}</p>
      {venue === 'reya' && <>
        {signerAddress ? <div className="form-field">
          <span>Reya signer address</span>
          <input aria-label="Reya signer address" value={signerAddress} readOnly onFocus={event => event.target.select()} />
          <button className="button secondary compact" type="button" disabled={busy} onClick={generateSigner}>Refresh signer address</button>
          <a href="https://app.reya.xyz/api-page" target="_blank" rel="noreferrer">Open Reya API settings</a>
        </div> : <button className="button secondary compact" type="button" disabled={busy} onClick={generateSigner}>Generate signer</button>}
      </>}
      {schema.fields.map(([name, label, type = 'text', defaultValue]) => <label className="form-field" key={name}>
        <span>{label}</span><input required type={type} name={name} defaultValue={defaultValue}
          autoCapitalize="none" spellCheck={false} autoComplete={type === 'password' ? 'new-password' : 'off'} />
      </label>)}
      <button className="button compact" disabled={busy || (venue === 'reya' && !signerAddress)}>{busy ? 'Verifying…' : 'Verify & connect'}</button>
    </form>}
    {error && <p className="notice" role="alert">{error}</p>}
  </div>;
}
