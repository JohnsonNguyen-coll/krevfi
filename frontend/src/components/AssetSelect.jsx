import { Asset } from './MarketIdentity.jsx';
import { SearchSelect } from './SearchSelect.jsx';

export function AssetSelect({ marketCatalog, value, onChange, className, disabled, includeAll = false, allLabel = 'All assets' }) {
  const assets = [...marketCatalog.values()];
  if (includeAll) assets.unshift({ id: '', name: allLabel });
  return <SearchSelect label="Assets" placeholder="Choose asset" value={value} onChange={onChange}
    className={className} disabled={disabled} options={assets}
    renderOption={asset => asset.id ? <Asset id={asset.id} data={asset} full /> : asset.name} />;
}
