import { appRoutes, followAppLink } from '../appRoutes.js';
import { Account, appId } from '../auth/PrivySession.jsx';
import { phaseTwo } from '../markets.js';
import { BrandLink } from './BrandLink.jsx';
import { HeaderDropdown } from './HeaderDropdown.jsx';

export function AppHeader({ screen }) {
  return <header className="topbar app-topbar"><div className="topbar-inner with-app-nav">
    <BrandLink />
    <nav className="app-nav" aria-label="App navigation">
      {[['radar', 'Funding Radar'], ['trade', 'Pair Trade'], ['positions', 'Positions']].map(([id, name]) =>
        <a className="app-nav-link" href={appRoutes[id]} onClick={event => followAppLink(event, id)}
          key={id} aria-current={screen === id ? 'page' : undefined}>{name}</a>)}
      <HeaderDropdown label="More" align="end" key={screen} openOnHover>{phaseTwo.map(name =>
        name === 'Market Making'
          ? <a className="header-dropdown-row" href={appRoutes.maker} key={name} aria-current={screen === 'maker' ? 'page' : undefined}
            onClick={event => followAppLink(event, 'maker')}>{name}</a>
          : <div className="header-dropdown-row" key={name}><span>{name}</span><small>Coming soon</small></div>)}</HeaderDropdown>
    </nav>
    {appId ? <Account /> : <button className="button compact app-sign-in" disabled title="Add a Privy app ID to enable sign-in">Sign in</button>}
  </div></header>;
}
