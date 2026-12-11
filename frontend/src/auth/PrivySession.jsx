import { PrivyProvider, usePrivy } from '@privy-io/react-auth';
import { toSolanaWalletConnectors } from '@privy-io/react-auth/solana';
import { HeaderDropdown } from '../components/HeaderDropdown.jsx';

export const appId = import.meta.env.VITE_PRIVY_APP_ID?.trim();
const authConfig = {
  loginMethods: ['email', 'wallet'],
  appearance: { theme: 'dark', accentColor: '#ffad78', walletChainType: 'ethereum-and-solana' },
  externalWallets: { solana: { connectors: toSolanaWalletConnectors() } },
};

export function Account() {
  const { ready, authenticated, login, logout, user } = usePrivy();
  const address = user?.wallet?.address;
  const label = user?.email?.address ?? (address ? address.slice(0, 6) + '…' + address.slice(-4) : 'Account');
  return authenticated
    ? <HeaderDropdown label={label} align="end"><button className="button secondary compact" onClick={logout}>Sign out</button></HeaderDropdown>
    : <button className="button compact app-sign-in" disabled={!ready} onClick={login}>Sign in</button>;
}
export function PrivySession({ children }) {
  return appId ? <PrivyProvider appId={appId} config={authConfig}>{children}</PrivyProvider> : children;
}
