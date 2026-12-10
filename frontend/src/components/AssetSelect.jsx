import { Asset } from './MarketIdentity.jsx';
import { SearchSelect } from './SearchSelect.jsx';

export function AssetSelect({ marketCatalog, value, onChange, className, disabled }) {
  return <SearchSelect label="Assets" placeholder="Choose asset" value={value} onChange={onChange}
    className={className} disabled={disabled} options={[...marketCatalog.values()]}
    renderOption={asset => <Asset id={asset.id} data={asset} full />} />;
}
