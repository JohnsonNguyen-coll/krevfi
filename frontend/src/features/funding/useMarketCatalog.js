import { useEffect, useState } from 'react';
import { assets } from '../../markets.js';

const defaults = new Map(assets.map(asset => [asset.id, asset]));

export function useMarketCatalog() {
  const [catalog, setCatalog] = useState(defaults);
  useEffect(() => {
    const controller = new AbortController();
    fetch('/api/markets', { signal: controller.signal })
      .then(response => {
        if (!response.ok) throw new Error('Market catalog unavailable.');
        return response.json();
      })
      .then(({ assets }) => {
        if (controller.signal.aborted) return;
        const extended = new Map(defaults);
        for (const asset of assets.sort((a, b) => a.id.localeCompare(b.id))) {
          const existing = extended.get(asset.id);
          extended.set(asset.id, { ...asset, ...existing, logo: existing?.logo ?? asset.logo });
        }
        setCatalog(extended);
      })
      .catch(() => {});
    return () => controller.abort();
  }, []);
  return catalog;
}
