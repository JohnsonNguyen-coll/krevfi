import { apiFetch } from '../../api.js';
import { useEffect, useState } from 'react';
import { assetInfo, assets } from '../../markets.js';

const defaults = new Map(assets.map(asset => [asset.id, asset]));

export function useMarketCatalog() {
  const [catalog, setCatalog] = useState(defaults);
  useEffect(() => {
    const controller = new AbortController();
    apiFetch('/api/markets', { signal: controller.signal })
      .then(response => {
        if (!response.ok) throw new Error('Market catalog unavailable.');
        return response.json();
      })
      .then(({ assets }) => {
        if (controller.signal.aborted) return;
        const extended = new Map(defaults);
        for (const asset of assets.sort((a, b) => a.id.localeCompare(b.id))) {
          const existing = extended.get(asset.id);
          const local = assetInfo(asset.id);
          extended.set(asset.id, { ...local, ...asset, ...existing,
            name: existing?.name ?? asset.name ?? local.name, logo: local.logo ?? asset.logo });

        }
        setCatalog(extended);
      })
      .catch(() => {});
    return () => controller.abort();
  }, []);
  return catalog;
}
