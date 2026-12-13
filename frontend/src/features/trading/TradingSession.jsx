import { apiFetch } from '../../api.js';
import { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { usePrivy } from '@privy-io/react-auth';
import { appId } from '../../auth/PrivySession.jsx';

const TradingContext = createContext(null);
const empty = { connections: [], positions: [] };
export const useTrading = () => useContext(TradingContext);

function useConfig() {
  const [config, setConfig] = useState(null);
  useEffect(() => {
    const controller = new AbortController();
    apiFetch('/api/trading/config', { signal: controller.signal })
      .then(response => response.json()).then(setConfig)
      .catch(() => { if (!controller.signal.aborted) setConfig({ configured: false }); });
    return () => controller.abort();
  }, []);
  return config;
}

function AuthenticatedSession({ children }) {
  const { ready, authenticated, getAccessToken, login, user } = usePrivy();
  const config = useConfig();
  const [account, setAccount] = useState(null);
  const [loadError, setLoadError] = useState('');
  const owner = user?.id;
  const request = useCallback(async (route, input) => {
    const token = await getAccessToken();
    if (!token) throw new Error('Sign in to continue.');
    const response = await apiFetch('/api/trading/' + route, {
      method: input === undefined ? 'GET' : 'POST',
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: input === undefined ? undefined : JSON.stringify(input),
    });
    const body = await response.json();
    if (!response.ok) throw new Error(body.error ?? 'Trading request failed.');
    return body;
  }, [getAccessToken]);
  const reload = useCallback(async () => {
    const data = await request('account');
    setAccount({ owner, data });
    setLoadError('');
  }, [owner, request]);
  const applyPosition = useCallback(position => {
    setAccount(previous => {
      const data = previous?.owner === owner ? previous.data : empty;
      const exists = data.positions.some(row => row.id === position.id);
      const positions = exists ? data.positions.map(row => row.id === position.id ? position : row) : [position, ...data.positions];
      return { owner, data: { ...data, positions } };
    });
  }, [owner]);
  useEffect(() => {
    if (!authenticated || !config?.configured) return;
    let cancelled = false;
    request('account').then(data => { if (!cancelled) { setAccount({ owner, data }); setLoadError(''); } })
      .catch(error => { if (!cancelled) setLoadError(error.message); });
    return () => { cancelled = true; };
  }, [authenticated, config?.configured, owner, request]);
  return <TradingContext.Provider value={{
    request, reload, applyPosition, account: authenticated && account?.owner === owner ? account.data : empty, config,
    authenticated, login, ready, loadError,
  }}>{children}</TradingContext.Provider>;
}

function PublicTradingSession({ children }) {
  const config = useConfig();
  return <TradingContext.Provider value={{ account: empty, config }}>{children}</TradingContext.Provider>;
}

export function TradingSession({ children }) {
  return appId ? <AuthenticatedSession>{children}</AuthenticatedSession>
    : <PublicTradingSession>{children}</PublicTradingSession>;
}

export function TradingAccess() {
  const { config, authenticated, login, ready, loadError } = useTrading();
  if (loadError) return <p className="notice" role="status">{loadError}</p>;
  if (!config) return <p className="notice">Checking trading availability…</p>;
  if (!config.configured) return <p className="notice">{config.network === 'mainnet' ? 'Mainnet' : 'Trading'} · Sign-in setup required</p>;
  if (!authenticated) return <button className="button secondary compact" disabled={!ready} onClick={login}>Sign in to connect venues</button>;
  return <p className="notice">{config.network === 'mainnet' ? 'Mainnet · Real funds' : 'Testnet · Test funds'}
    {!config.enabled && ' · Order submission disabled'}</p>;
}
