export function AssetSelect({ marketCatalog, value, onChange, className }) {
  return <select className={className} aria-label="Choose an asset" value={value} onChange={event => onChange(event.target.value)}>
    {[...marketCatalog.values()].map(row => <option key={row.id} value={row.id}>
      {row.name && row.name !== row.id ? row.id + ' · ' + row.name : row.id}
    </option>)}
  </select>;
}
