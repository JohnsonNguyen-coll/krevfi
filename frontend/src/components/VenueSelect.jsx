import { fundingVenues, venues } from '../markets.js';
import { Venue } from './MarketIdentity.jsx';
import { SearchSelect } from './SearchSelect.jsx';

export function VenueSelect({ value, onChange, exclude, disabled, filter = false, label = 'Venues' }) {
  const options = (filter ? fundingVenues : venues).map(venue => ({ ...venue, disabled: venue.id === exclude }));
  if (filter) options.unshift({ id: '', name: 'All venues' });
  return <SearchSelect label={label} placeholder="Choose venue" options={options} value={value} onChange={onChange}
    disabled={disabled} renderOption={venue => venue.id ? <Venue id={venue.id} /> : venue.name} />;
}
