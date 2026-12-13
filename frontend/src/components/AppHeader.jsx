import { appRoutes, followAppLink } from '../appRoutes.js';
import { Account, appId } from '../auth/PrivySession.jsx';
import { phaseTwo } from '../markets.js';
import { BrandLink } from './BrandLink.jsx';
import { HeaderDropdown } from './HeaderDropdown.jsx';

export function AppHeader({ screen }) {
  return <header className="topbar app-topbar"><div className="topbar-inner with-app-nav">
    <BrandLink />
    <nav className="app-nav" aria-label="App navigation">
      {[['radar', 'Funding Radar'], ['trade', 'Pair Trade'], ['maker', 'Market Making'], ['positions', 'Positions']].map(([id, name]) =>
        <a className="app-nav-link" href={appRoutes[id]} onClick={event => followAppLink(event, id)}
          key={id} aria-current={screen === id ? 'page' : undefined}>{name}</a>)}
      <HeaderDropdown label="More" align="end" key={screen} openOnHover>{phaseTwo.map(name =>
        <div className="header-dropdown-row" key={name}><span>{name}</span><small>Coming soon</small></div>)}</HeaderDropdown>
    </nav>
    {appId ? <Account /> : <button className="button compact app-sign-in" disabled title="Add a Privy app ID to enable sign-in">Sign in</button>}
  </div></header>;
}
