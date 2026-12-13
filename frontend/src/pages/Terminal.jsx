import { useEffect, useState } from 'react';
import { AppHeader } from '../components/AppHeader.jsx';
import { AppFooter } from '../components/AppFooter.jsx';
import { FundingRadar } from '../features/funding/FundingRadar.jsx';
import { useMarketCatalog } from '../features/funding/useMarketCatalog.js';
import { PairTrade } from '../features/trading/PairTrade.jsx';
import { MarketMaking } from '../features/trading/MarketMaking.jsx';
import { Positions } from '../features/trading/Positions.jsx';
import { TradingSession } from '../features/trading/TradingSession.jsx';
import { appNavigationEvent, appScreenFromLocation, navigateApp } from '../appRoutes.js';
import '../interface.css';

export function Terminal() {
  const [screen, setScreen] = useState(appScreenFromLocation);
  const [asset, setAsset] = useState('');
  const marketCatalog = useMarketCatalog();
  const [draft, setDraft] = useState({ asset: 'NVDA', long: '', short: '', size: '400' });
  useEffect(() => {
    const navigate = () => {
      setScreen(appScreenFromLocation());
      window.scrollTo(0, 0);
    };
    window.addEventListener('popstate', navigate);
    window.addEventListener(appNavigationEvent, navigate);
    return () => {
      window.removeEventListener('popstate', navigate);
      window.removeEventListener(appNavigationEvent, navigate);
    };
  }, []);
  function create(row, estimate) {
    setDraft(previous => row ? {
      ...previous, asset: row.asset, long: row.long.venue, short: row.short.venue, spread: row.spread, apr: row.apr,
      ...(estimate && { size: String(estimate.capital / 2), holdMinutes: String(estimate.hours * 60),
        slippageBps: String(estimate.slippageBps) }),
      pairKey: row.long.venue + ':' + row.short.venue + ':' + row.asset,
    } : { ...previous, asset: asset || previous.asset, long: '', short: '', spread: null, apr: null, pairKey: null });
    navigateApp('trade');
  }
  return <div className="terminal-layout"><AppHeader screen={screen} /><main className="container app-shell">
    <TradingSession>
      <div hidden={screen !== 'radar'}><FundingRadar active={screen === 'radar'} create={create} asset={asset} setAsset={setAsset} marketCatalog={marketCatalog} /></div>
      {screen === 'trade' && <PairTrade draft={draft} marketCatalog={marketCatalog} update={changes => setDraft(current => ({ ...current, ...changes }))} />}
      {screen === 'maker' && <MarketMaking marketCatalog={marketCatalog} />}
      {screen === 'positions' && <Positions create={() => create()} marketCatalog={marketCatalog} />}
    </TradingSession>
  </main><AppFooter /></div>;
}
