import { venues } from '../markets.js';
import { Venue } from './MarketIdentity.jsx';
import { SearchSelect } from './SearchSelect.jsx';

export function VenueSelect({ value, onChange, exclude, disabled, filter = false, availableVenues = venues, label = 'Venues' }) {
  const options = availableVenues.map(venue => ({ ...venue, disabled: venue.id === exclude }));
  if (filter) options.unshift({ id: '', name: 'All venues' });
  return <SearchSelect label={label} placeholder="Choose venue" options={options} value={value} onChange={onChange}
    paginated={false} disabled={disabled} renderOption={venue => venue.id ? <Venue id={venue.id} /> : venue.name} />;
}
