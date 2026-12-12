import { useConnectWallet, useWallets } from '@privy-io/react-auth';
import { useEffect, useRef, useState } from 'react';
import { createWalletClient, custom, isAddress } from 'viem';
import { SearchSelect } from '../../components/SearchSelect.jsx';
import { reyaPermissionTypedData } from './reyaPermission.js';
import { useTrading } from './TradingSession.jsx';

const shortAddress = address => address.slice(0, 6) + '…' + address.slice(-4);

export function ReyaConnection() {
  const { request, reload } = useTrading();
  const { wallets, ready } = useWallets();
  const { connectWallet } = useConnectWallet();
  const ethereumWallets = wallets.filter(wallet => isAddress(wallet.address, { strict: false }));
  const [selectedWallet, setSelectedWallet] = useState('');
  const wallet = ethereumWallets.find(item => item.address === selectedWallet) ?? ethereumWallets[0];
  const ownerWallet = wallet?.address;
  const [lookup, setLookup] = useState(null);
  const [attempt, setAttempt] = useState(0);
  const [accountId, setAccountId] = useState('');
  const [step, setStep] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const connection = useRef(null);

  useEffect(() => () => connection.current?.abort(), []);

  useEffect(() => {
    if (!ownerWallet) return;
    let active = true;
    setAccountId('');
    setError('');
    setStep('');
    request('reya-accounts', { ownerWallet }).then(data => {
      if (!Array.isArray(data?.accounts)) throw new Error('Could not load Reya accounts. Try again shortly.');
      if (active) setLookup({ ownerWallet, attempt, request, accounts: data.accounts });
    }).catch(failure => {
      if (active) setLookup({ ownerWallet, attempt, request, error: failure.message });
    });
    return () => { active = false; };
  }, [ownerWallet, request, attempt]);

  const accountLookup = lookup && lookup.ownerWallet === ownerWallet && lookup.attempt === attempt
    && lookup.request === request ? lookup : null;
  const accounts = accountLookup?.accounts;
  const accountPlaceholder = !accountLookup ? 'Finding Reya accounts…'
    : accountLookup.error ? 'Could not load accounts' : accounts.length ? 'Choose account' : 'No Reya perp accounts';
  const selectedAccount = accounts?.find(account => account.id === accountId) ?? (accounts?.length === 1 ? accounts[0] : null);

  async function authorize(event) {
    event.preventDefault();
    if (!wallet || !selectedAccount || busy) return;
    const controller = new AbortController();
    connection.current = controller;
    setBusy(true);
    setError('');
    setStep('Preparing Reya connection…');
    try {
      let result = await request('reya-signer', { ownerWallet, accountId: selectedAccount.id });
      if (controller.signal.aborted) return;
      if (result.state === 'sign') {
        setStep('Approve trading permission in your wallet.');
        const client = createWalletClient({ account: ownerWallet, transport: custom(await wallet.getEthereumProvider()) });
        const typedData = reyaPermissionTypedData(ownerWallet, result.address, result.deadline);
        if (controller.signal.aborted) return;
        const signature = await client.signTypedData(typedData);
        if (controller.signal.aborted) return;
        result = await request('reya-authorize', { signature });
      }
      if (controller.signal.aborted) return;
      setStep('Waiting for Reya to confirm trading permission…');
      for (let attempt = 0; result.state === 'pending' && attempt < 24; attempt++) {
        await new Promise(resolve => setTimeout(resolve, 1_500));
        if (controller.signal.aborted) return;
        result = await request('reya-status', {});
      }
      if (controller.signal.aborted) return;
      if (result.state === 'connected') {
        await reload();
      } else if (result.state === 'pending') {
        setStep('Reya is still confirming permission. Check again shortly.');
      } else {
        setStep('');
        setError('Reya has not confirmed permission. Try connecting again.');
      }
    } catch (failure) {
      if (!controller.signal.aborted) {
        setStep('');
        setError(failure.shortMessage ?? failure.message);
      }
    } finally {
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  if (!ownerWallet) return <div className="connection-form">
    <p className="venue-connection-note">Connect the Ethereum wallet that owns your Reya account.</p>
    <button className="button secondary compact" type="button" disabled={!ready}
      onClick={() => connectWallet({ walletChainType: 'ethereum-only' })}>Connect owner wallet</button>
  </div>;

  return <form className="connection-form" onSubmit={authorize}>
    <div className="form-field"><span>Reya owner wallet</span>
      <SearchSelect label="Reya owner wallets" options={ethereumWallets.map(item => ({ id: item.address, name: shortAddress(item.address) }))}
        value={ownerWallet} onChange={setSelectedWallet} disabled={busy} renderOption={option => option.name} />
      <button className="button secondary compact" type="button" disabled={busy}
        onClick={() => connectWallet({ walletChainType: 'ethereum-only' })}>Connect another wallet</button>
    </div>
    <div className="form-field"><span>Reya perp account</span>
      <SearchSelect label="Reya perp accounts" placeholder={accountPlaceholder}
        options={(accounts ?? []).map(account => ({ id: account.id, name: (account.name || account.type) + ' · ' + account.id }))}
        value={selectedAccount?.id ?? ''} onChange={setAccountId} disabled={busy || !accounts?.length} renderOption={option => option.name} />
    </div>
    {accountLookup?.error && <p className="venue-connection-note" role="alert">{accountLookup.error}</p>}
    {accounts?.length === 0 && <p className="venue-connection-note" role="status">
      This wallet has no Reya perp account. Choose another wallet or <a href="https://app.reya.xyz/" target="_blank" rel="noreferrer">open Reya</a> to create one.
    </p>}
    {accountLookup?.error || accounts?.length === 0
      ? <button className="button secondary compact" type="button" onClick={() => setAttempt(value => value + 1)}>Retry account lookup</button>
      : <button className="button compact" type="submit" disabled={!selectedAccount || busy}>
        {busy ? 'Connecting…' : step ? 'Check Reya connection' : 'Sign & connect'}
      </button>}
    {selectedAccount && <p className="venue-connection-note">Approve trading permission in your wallet for the Reya signer.</p>}
    {step && <p className="venue-connection-note" role="status">{step}</p>}
    {error && <p className="venue-connection-note" role="alert">{error}</p>}
  </form>;
}
