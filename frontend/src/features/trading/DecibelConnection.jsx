import { usePrivy, useWallets } from '@privy-io/react-auth';
import { useEffect, useState } from 'react';
import { SearchSelect } from '../../components/SearchSelect.jsx';
import { useTrading } from './TradingSession.jsx';

const short = address => address.slice(0, 6) + '…' + address.slice(-5);
const ethereum = address => /^0x[0-9a-f]{40}$/i.test(address);
const aptos = address => /^0x[0-9a-f]{1,64}$/i.test(address);

export function DecibelConnection() {
  const { user } = usePrivy();
  const { wallets, ready } = useWallets();
  const login = user?.wallet?.address;
  const addresses = [...new Set([login, ...wallets.map(w => w.address)]
    .filter(ethereum).map(address => address.toLowerCase()))];
  const [wallet, setWallet] = useState('');
  const owner = addresses.includes(wallet) ? wallet : addresses[0];
  if (!ready && !owner) return <p role="status">Loading wallet…</p>;
  if (!owner) return <p role="status">Sign in with the Ethereum wallet you use on Decibel.</p>
  return <DecibelForm key={[user?.id, login, owner].join(':')} {...{ owner, addresses, setWallet }} />;
}

export function DecibelForm({ owner, addresses, setWallet }) {
  const { request, reload } = useTrading();
  const [accounts, setAccounts] = useState(null);
  const [lookupError, setLookupError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [selected, setSelected] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let active = true;
    setAccounts(null);
    setLookupError('');
    request('decibel-subaccounts', { owner }).then(data => {
      if (!active) return;
      if (!Array.isArray(data?.accounts) || data.accounts.some(row => !aptos(row?.address)))
        throw new Error('Unexpected account list. Please retry.');
      const rows = data.accounts.map(({ address, primary }) => ({
        id: address, primary, name: (primary ? 'Primary account' : 'Subaccount') + ' · ' + short(address),
      })).sort((a, b) => Number(b.primary) - Number(a.primary));
      setAccounts(rows);
      setSelected(rows.find(row => row.primary)?.id ?? (rows.length === 1 ? rows[0].id : ''));
    }).catch(failure => {
      if (active) { setLookupError(failure.message); setAccounts([]); }
    });
    return () => { active = false; };
  }, [owner, request, attempt]);

  async function connect(event) {
    event.preventDefault();
    if (busy || !selected) return;
    const form = event.currentTarget;
    const fields = new FormData(form);
    setBusy(true);
    setError('');
    try {
      await request('connect', { venue: 'decibel', subaccount: selected,
        apiWalletKey: fields.get('apiWalletKey').trim(), consent: fields.has('consent') });
      form.reset();
      await reload();
    } catch (failure) { setError(failure.message); }
    finally { setBusy(false); }
  }

  const loading = !accounts;
  const count = accounts?.length ?? 0;
  return <form className="connection-form decibel-form" autoComplete="off" onSubmit={connect}
    onChange={() => setError('')}>
    {addresses.length > 1 && <div className="form-field"><span>Owner wallet</span>
      <SearchSelect label="Owner wallet" value={owner} disabled={busy} onChange={setWallet}
        options={addresses.map(id => ({ id, name: short(id) }))} renderOption={row => row.name} />
    </div>}
    <div className="form-field">
      <span>Trading account</span>
      <SearchSelect label="Trading account" options={accounts ?? []} value={selected}
          disabled={busy || !count} placeholder={loading ? 'Finding accounts…' : lookupError ? 'Lookup unavailable'
            : count ? 'Choose account' : 'No accounts found'}
          onChange={id => { setSelected(id); setError(''); }}
          renderOption={row => <span className="decibel-option" title={row.id}>{row.primary ? 'Primary account' : 'Subaccount'} <small>{short(row.id)}</small></span>} />
      <div className="decibel-line" role="status"><small>{loading ? short(owner) : lookupError ||
          (count ? count + (count === 1 ? ' account' : ' accounts') + ' · ' + short(owner) : 'No accounts for ' + short(owner) + '. Check your Decibel wallet.')}</small>
          {!loading && <button type="button" disabled={busy} onClick={() => {
            setAccounts(null); setSelected(''); setError(''); setAttempt(attempt + 1);
          }}>{count ? 'Refresh' : 'Retry'}</button>}
      </div>
    </div>
    <div className="decibel-line decibel-title"><strong>API wallet</strong>
      <a href="https://app.decibel.trade/api" target="_blank" rel="noreferrer">Decibel API settings</a>
    </div>
    <label className="form-field"><span>Trading API wallet key</span>
      <input type="password" name="apiWalletKey" required disabled={busy || !selected} autoComplete="new-password" />
    </label>
    <small>Never enter your main wallet key. Keep APT in the API wallet for gas.</small>
    <label className="decibel-consent" key={selected + attempt}>
      <input type="checkbox" name="consent" required disabled={busy || !selected} />
      <span>
        <strong>Authorize trading</strong>
        I allow Krevfi to store my encrypted API key and trade on this account.
        <small>Trading can cause losses.</small>
      </span>
    </label>
    {error && <p className="negative" role="alert">{error}</p>}
    <button className="button compact" disabled={busy || !selected}>{busy ? 'Verifying…' : 'Connect API'}</button>
  </form>;
}
