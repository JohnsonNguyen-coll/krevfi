import { useEffect, useState } from 'react';
import { AppHeader } from '../components/AppHeader.jsx';
import { FundingRadar } from '../features/funding/FundingRadar.jsx';
import { PairTrade } from '../features/trading/PairTrade.jsx';

function getScreen() {
  const screen = window.location.hash.slice(1);
  return screen === 'trade' || screen === 'positions' ? screen : 'radar';
}

export function Terminal() {
  const [screen, setScreen] = useState(getScreen);
  const [asset, setAsset] = useState('NVDA');
  const [draft, setDraft] = useState({ asset: 'NVDA', long: '', short: '', size: '400' });
  useEffect(() => {
    const navigate = () => setScreen(getScreen());
    window.addEventListener('hashchange', navigate);
    return () => window.removeEventListener('hashchange', navigate);
  }, []);
  function create(row) {
    setDraft(previous => row ? {
      ...previous, asset: row.asset, long: row.long.venue, short: row.short.venue, spread: row.spread,
      pairKey: row.long.venue + ':' + row.short.venue + ':' + row.asset,
    } : { ...previous, asset, long: '', short: '', spread: null, pairKey: null });
    window.location.hash = 'trade';
  }
  return <><AppHeader screen={screen} /><main className="container app-shell">
    <div hidden={screen !== 'radar'}><FundingRadar create={create} asset={asset} setAsset={setAsset} /></div>
    {screen === 'trade' && <PairTrade draft={draft} update={changes => setDraft(current => ({ ...current, ...changes }))} />}
    {screen === 'positions' && <><section className="app-title"><div><p className="eyebrow">Funding arbitrage</p><h1>Positions</h1>
      <p>Track both legs of each position.</p></div><button className="button" onClick={() => create()}>Create Bot</button></section>
      <section className="terminal-panel"><p className="notice">Live position tracking is unavailable in this build.</p></section></>}
  </main></>;
}
