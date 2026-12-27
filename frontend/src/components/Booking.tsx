import { localDate, money } from '../lib/api';
import { type Filters, type SearchSort, hasCenter } from '../lib/search';
import { type BookingProps, useBooking } from '../app/useBooking';
import { SearchTypeahead } from './SearchTypeahead';
import { Landscape, StayIcon } from './StayArt';

export function Booking({ catalog, ready, hosted, paymentsConfigured, onProfile, onBook, onBackend }: BookingProps) {
  const { filters, searched, selection, searching, quoting, reserving, problem, notice, expired,
    checkoutDialog, resultsHeading, cities, center, featured, closeQuote, revise, search, getQuote,
    reserve, chooseCity, chooseDestination, openCity } = useBooking({ catalog, ready, hosted, paymentsConfigured, onBook, onBackend });
  return <section className="stay-booking" aria-label="Find a stay">
    <form className="stay-search" onSubmit={e => { e.preventDefault(); void search(false); }}>
      <fieldset className="booking-fields search-fields" disabled={reserving}>
        <SearchTypeahead value={filters.q} destinationLabel={center?.name} onChange={q => revise({q})} onSelect={chooseDestination} />
        <label>Check in <input type="date" required min={localDate()} value={filters.checkIn} onChange={e => revise({checkIn: e.target.value})} /></label>
        <label>Check out <input type="date" required min={filters.checkIn} value={filters.checkOut} onChange={e => revise({checkOut: e.target.value})} /></label>
        <label>Guests <input type="number" min="1" max="12" required value={filters.guests} onChange={e => revise({guests: e.target.value})} /></label>
        <button className="primary search-submit" type="submit" disabled={reserving||searching==='search'}><StayIcon name="search"/>{searching==='search'?'Searching…':'Search'}</button>
      </fieldset>
      <details className="search-filters">
        <summary><StayIcon name="filter"/> Filters{center?` · ${center.name}`:''}</summary>
        <fieldset className="grid-two filter-fields" disabled={reserving}>
        <label className="search-location">Country <select aria-label="Country" value={filters.country} onChange={e => revise({
          country: e.target.value, city: '', nearby: false, sort: filters.sort === 'distance' ? 'price' : filters.sort,
        })}><option value="">All countries</option>{catalog.countries.map(v => <option key={v.code} value={v.code}>{v.name}</option>)}</select></label>
        <label className="search-location">{filters.nearby ? 'Center city' : 'City'} <select aria-label={filters.nearby ? 'Center city' : 'City'} value={filters.city} onChange={e => chooseCity(e.target.value)}>
          <option value="">All cities</option>
          {cities.map(v => <option key={v.id} value={v.id}>{v.name}{!filters.country ? ` (${v.countryCode})` : ''}</option>)}</select></label>
          <label>Property type <select value={filters.propertyType??''} onChange={event=>revise({propertyType:event.target.value as Filters['propertyType']})}>
            <option value="">All properties</option><option value="hotel">Hotels</option><option value="apartment">Apartments</option>
          </select></label>
          <label>Min. nightly price (€) <input type="number" min="0" step="0.01" value={filters.minPrice} onChange={e => revise({minPrice: e.target.value})} /></label>
          <label>Max. nightly price (€) <input type="number" min="0" step="0.01" value={filters.maxPrice} onChange={e => revise({maxPrice: e.target.value})} /></label>
          <label>Minimum rating <select aria-label="Minimum rating" value={filters.minRating} onChange={e => revise({minRating: e.target.value})}>
            <option value="">Any rating</option>{[1,2,3,3.5,4,4.5,5].map(n => <option value={n} key={n}>{n}+</option>)}
          </select></label>
          <label>Sort by <select aria-label="Sort by" value={filters.sort} onChange={e => revise({sort: e.target.value as SearchSort})}>
            <option value="price">Price</option><option value="relevance">Relevance</option><option value="rating">Rating</option>
            <option value="distance" disabled={!filters.nearby}>Distance</option>
          </select></label>
          <label className="checkbox nearby-filter"><input type="checkbox" checked={filters.nearby} disabled={!hasCenter(center)}
            onChange={e => revise({nearby: e.target.checked, sort: !e.target.checked && filters.sort === 'distance' ? 'price' : filters.sort})} /> Search around selected city</label>
          {filters.nearby && <label>Radius (km) <input type="number" min="0.1" max="500" step="0.1" required value={filters.radiusKm} onChange={e => revise({radiusKm: e.target.value})} /></label>}
        </fieldset>
      </details>
    </form>

    {problem&&!selection&&<p className="error" role="alert">{problem}</p>}
    {notice&&<p className="success" role="status">{notice}</p>}
    {!ready&&<div className="guest-notice"><span>Complete your profile before booking.</span>
      <button type="button" className="secondary small" onClick={onProfile}>Go to profile</button></div>}
    {!searched&&!searching&&featured.length>0&&<section className="destination-panel">
      <h2>Explore destinations</h2>
      <div className="stay-grid">{featured.map((city,index)=><button type="button" className="destination-card" key={city.id}
        onClick={()=>openCity(city)}><Landscape variant={index+1}/><span><strong>{city.name}</strong>
          <small>{catalog.countries.find(country=>country.code===city.countryCode)?.name??city.countryCode}</small></span><StayIcon name="arrow"/></button>)}</div>
    </section>}
    {searched&&<section className="results">
      <h2 tabIndex={-1} ref={resultsHeading}>{searched.rooms.length?'Available stays':'No stays found'}</h2>
      {!searched.rooms.length&&<p className="muted empty-results">Try different dates or remove a filter.</p>}
      <div className="stay-grid">{searched.rooms.map(room=>{
        const city=catalog.cities.find(value=>value.id===room.cityId);
        const country=catalog.countries.find(value=>value.code===city?.countryCode);
        return <article className="stay-card" key={room.id}>
          <div className="stay-card-art"><Landscape variant={room.cityId}/></div>
          <div className="stay-card-body">
            <div className="stay-card-location"><span>{[city?.name,country?.name].filter(Boolean).join(', ')}</span>
              {typeof room.rating==='number'&&Number.isFinite(room.rating)&&<span className="rating"><StayIcon name="star"/>{room.rating.toFixed(1)}{room.reviewCount?` (${room.reviewCount})`:''}</span>}
            </div>
            <h3>{room.name}</h3>
            <p className="muted">{room.propertyType?(room.propertyType==='hotel'?'Hotel · ':'Apartment · '):''}Up to {room.capacity} guests
              {typeof room.distanceKm==='number'&&Number.isFinite(room.distanceKm)?` · ${room.distanceKm.toFixed(1)} km from city centre`:''}</p>
            <div className="stay-card-bottom"><div><strong>{money(room.amount??room.price,room.currency)}</strong>
              <small>{room.amount===undefined?' / night':' estimated total'}</small></div>
              <button type="button" className="secondary" disabled={reserving||!!searching||!ready||quoting===room.id}
                aria-label={`View stay: ${room.name}`} onClick={()=>void getQuote(room)}>{quoting===room.id?'Checking…':'View stay'}</button>
            </div>
          </div>
        </article>;
      })}</div>
      {searched.nextOffset!==null&&<button className="secondary load-rooms" type="button" disabled={!!searching||reserving} onClick={()=>void search(true)}>
        {searching==='more'?'Loading…':'Show more stays'}</button>}
    </section>}
    {selection&&searched&&<dialog className="stay-dialog" ref={checkoutDialog} aria-labelledby="review-stay"
      onCancel={event=>{event.preventDefault();closeQuote();}}>
      <div className="stay-dialog-head"><h2 id="review-stay">Review your stay</h2>
        <button type="button" className="icon-button" aria-label="Close" disabled={reserving} onClick={closeQuote}><StayIcon name="close"/></button>
      </div>
      <div className="stay-dialog-body">
        <h3>{selection.room.name}</h3>
        <dl><div><dt>Check-in</dt><dd>{searched.query.checkIn}</dd></div>
          <div><dt>Check-out</dt><dd>{searched.query.checkOut}</dd></div>
          <div><dt>Guests</dt><dd>{searched.query.guests}</dd></div>
          <div className="stay-total"><dt>Total for your stay</dt><dd>{money(selection.quote.amount,selection.quote.currency)}</dd></div>
        </dl>
        {problem&&<p className="error" role="alert">{problem}</p>}
        {expired?<div className="guest-notice">This price has expired. Check the latest price.</div>:
          !paymentsConfigured?<p className="guest-notice">Online payments are not available.</p>:null}
        {expired?<button type="button" className="secondary" disabled={quoting!==null} onClick={()=>void getQuote(selection.room)}>Refresh price</button>:
          <button type="button" className="primary" disabled={!ready||reserving||!paymentsConfigured}
            onClick={()=>void reserve()}>{reserving?'Reserving…':'Reserve stay'}</button>}
      </div>
    </dialog>}
  </section>;
}
