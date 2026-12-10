import { VenueSelect } from '../../components/VenueSelect.jsx';
import { VenueConnection } from './VenueConnection.jsx';

export function TradeLeg({ side, venue, exclude, disabled, onChange }) {
  const long = side === 'long';
  return <section className={'leg trade-leg trade-leg-' + side}>
    <div className="trade-leg-head">
      <h3>{long ? 'Long leg' : 'Short leg'}</h3>
      <span className={'trade-side ' + (long ? 'positive' : 'negative')}>{long ? 'Buy' : 'Sell'}</span>
    </div>
    <div className="form-field"><span>Venue</span>
      <VenueSelect label={long ? 'Long venues' : 'Short venues'} value={venue} exclude={exclude}
        disabled={disabled} onChange={onChange} />
    </div>
    {venue && <VenueConnection key={venue} venue={venue} />}
  </section>;
}
