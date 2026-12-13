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
  return <DecibelForm key={[user?.id, login, owner].join(':')} {...{ owner, addresses, setWallet }} />;
}

export function DecibelForm({ owner, addresses, setWallet }) {
  const { request, reload } = useTrading();
  const [accounts, setAccounts] = useState(null);
  const [lookupError, setLookupError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [manual, setManual] = useState(!owner);
  const [selected, setSelected] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!owner || manual) return;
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
  }, [owner, request, attempt, manual]);

  async function connect(event) {
    event.preventDefault();
    if (busy) return;
    const form = event.currentTarget;
    const fields = new FormData(form);
    const subaccount = manual ? fields.get('subaccount').trim() : selected;
    const apiWalletAddress = fields.get('apiWalletAddress').trim();
    if (!aptos(subaccount)) return setError('Enter a valid trading subaccount from Decibel Accounts.');
    if (apiWalletAddress && !aptos(apiWalletAddress)) return setError('Copy the wallet address from Decibel API settings.');
    if (subaccount.toLowerCase() === apiWalletAddress.toLowerCase())
      return setError('The trading account and API wallet must have different addresses.');
    setBusy(true);
    setError('');
    try {
      await request('connect', { venue: 'decibel', subaccount, apiWalletAddress,
        apiWalletKey: fields.get('apiWalletKey').trim(), consent: fields.has('consent') });
      form.reset();
      await reload();
    } catch (failure) { setError(failure.message); }
    finally { setBusy(false); }
  }

  const loading = !manual && !accounts;
  const count = accounts?.length ?? 0;
  return <form className="connection-form decibel-form" autoComplete="off" onSubmit={connect}
    onChange={() => setError('')}>
    {addresses.length > 1 && <div className="form-field"><span>Owner wallet</span>
      <SearchSelect label="Owner wallet" value={owner} disabled={busy} onChange={setWallet}
        options={addresses.map(id => ({ id, name: short(id) }))} renderOption={row => row.name} />
    </div>}
    <div className="form-field">
      <div className="decibel-line"><span>Trading account</span>
        {owner && <button type="button" disabled={busy} onClick={() => {
          setManual(!manual); setError(''); setAccounts(null); setSelected('');
        }}>{manual ? 'Select account' : 'Enter manually'}</button>}
      </div>
      {manual ? <input name="subaccount" aria-label="Decibel subaccount address" required disabled={busy}
        spellCheck={false} autoCapitalize="none" /> :
        <SearchSelect label="Trading account" options={accounts ?? []} value={selected}
          disabled={busy || !count} placeholder={loading ? 'Finding accounts…' : lookupError ? 'Lookup unavailable'
            : count ? 'Choose account' : 'No accounts found'}
          onChange={id => { setSelected(id); setError(''); }}
          renderOption={row => <span className="decibel-option" title={row.id}>{row.primary ? 'Primary account' : 'Subaccount'} <small>{short(row.id)}</small></span>} />}
      {manual ? <small>Copy the address from <a href="https://app.decibel.trade/accounts" target="_blank" rel="noreferrer">Decibel Accounts</a> under Subaccounts.</small> :
        <div className="decibel-line" role="status"><small>{loading ? short(owner) : lookupError ||
          (count ? count + (count === 1 ? ' account' : ' accounts') + ' · ' + short(owner) : 'No trading accounts for ' + short(owner))}</small>
          {!loading && <button type="button" disabled={busy} onClick={() => {
            setAccounts(null); setSelected(''); setError(''); setAttempt(attempt + 1);
          }}>{count ? 'Refresh' : 'Retry'}</button>}
        </div>}
    </div>
    <div className="decibel-line decibel-title"><strong>API wallet</strong>
      <a href="https://app.decibel.trade/api" target="_blank" rel="noreferrer">Decibel API settings</a>
    </div>
    <div className="decibel-fields">
      <label className="form-field"><span>API wallet address <small>· Optional</small></span>
        <input disabled={busy} name="apiWalletAddress" spellCheck={false} autoCapitalize="none" />
      </label>
      <label className="form-field"><span>Trading API wallet key</span>
        <input type="password" name="apiWalletKey" required disabled={busy} autoComplete="new-password" />
      </label>
    </div>
    <small>Leave the address blank to derive it from the API key. Never enter your main wallet key. Keep APT in the API wallet for gas.</small>
    <label className="decibel-consent" key={(manual ? 'manual' : selected) + attempt}>
      <input type="checkbox" name="consent" required disabled={busy} />
      <span>I authorize Krevfi to store my encrypted API key and trade on this account. Trading can cause losses.</span>
    </label>
    {error && <p className="negative" role="alert">{error}</p>}
    <button className="button compact" disabled={busy || (!manual && !selected)}>{busy ? 'Verifying…' : 'Connect API'}</button>
  </form>;
}
