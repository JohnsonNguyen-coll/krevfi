import { appRoutes, followAppLink } from "../appRoutes.js";

export function AppFooter() {
  return <footer className="app-footer">
    <div className="container app-footer-inner">
      <a href="/">Krevfi</a>
      <nav aria-label="App footer">
        <a href={appRoutes.radar} onClick={event => followAppLink(event, "radar")}>Funding Radar</a>
        <a href={appRoutes.maker} onClick={event => followAppLink(event, "maker")}>Market Making</a>
        <a href={appRoutes.positions} onClick={event => followAppLink(event, "positions")}>Positions</a>
      </nav>
    </div>
  </footer>;
}
