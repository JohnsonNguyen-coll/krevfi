import { Account, appId } from '../auth/PrivySession.jsx';
import { phaseTwo } from '../markets.js';
import { BrandLink } from './BrandLink.jsx';
import { HeaderDropdown } from './HeaderDropdown.jsx';

export function AppHeader({ screen }) {
  return <header className="topbar"><div className="topbar-inner with-app-nav">
    <BrandLink />
    <nav className="app-nav" aria-label="App navigation">
      {[['radar', 'Funding Radar'], ['trade', 'Pair Trade'], ['positions', 'Positions']].map(([id, name]) =>
        <a href={'#' + id} key={id} aria-current={screen === id ? 'page' : undefined}>{name}</a>)}
      <HeaderDropdown label="More">{phaseTwo.map(name =>
        <div className="header-dropdown-row" key={name}><span>{name}</span><small>Coming soon</small></div>)}</HeaderDropdown>
    </nav>
    {appId ? <Account /> : <button className="button secondary compact" disabled title="Add a Privy app ID to enable sign-in">Sign in</button>}
  </div></header>;
}
