import { useEffect, useState } from 'react';
import { AppHeader } from '../components/AppHeader.jsx';
import { AppFooter } from '../components/AppFooter.jsx';
import { FundingRadar } from '../features/funding/FundingRadar.jsx';
import { useMarketCatalog } from '../features/funding/useMarketCatalog.js';
import { PairTrade } from '../features/trading/PairTrade.jsx';
import { Positions } from '../features/trading/Positions.jsx';
import { TradingSession } from '../features/trading/TradingSession.jsx';
import '../interface.css';

function getScreen() {
  const screen = window.location.hash.slice(1);
  return screen === 'trade' || screen === 'positions' ? screen : 'radar';
}

export function Terminal() {
  const [screen, setScreen] = useState(getScreen);
  const [asset, setAsset] = useState('NVDA');
  const marketCatalog = useMarketCatalog();
  const [draft, setDraft] = useState({ asset: 'NVDA', long: '', short: '', size: '400' });
  useEffect(() => {
    const navigate = () => {
      setScreen(getScreen());
      window.scrollTo(0, 0);
    };
    window.addEventListener('hashchange', navigate);
    return () => window.removeEventListener('hashchange', navigate);
  }, []);
  function create(row) {
    setDraft(previous => row ? {
      ...previous, asset: row.asset, long: row.long.venue, short: row.short.venue, spread: row.spread, apr: row.apr,
      pairKey: row.long.venue + ':' + row.short.venue + ':' + row.asset,
    } : { ...previous, asset, long: '', short: '', spread: null, apr: null, pairKey: null });
    window.location.hash = 'trade';
  }
  return <div className="terminal-layout"><AppHeader screen={screen} /><main className="container app-shell">
    <div hidden={screen !== 'radar'}><FundingRadar create={create} asset={asset} setAsset={setAsset} marketCatalog={marketCatalog} /></div>
    <TradingSession>
      {screen === 'trade' && <PairTrade draft={draft} marketCatalog={marketCatalog} update={changes => setDraft(current => ({ ...current, ...changes }))} />}
      {screen === 'positions' && <Positions create={() => create()} marketCatalog={marketCatalog} />}
    </TradingSession>
  </main><AppFooter /></div>;
}
