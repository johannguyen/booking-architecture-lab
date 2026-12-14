import { useEffect, useRef, useState } from 'react';
import { type Catalog, type Quote, type Room, type Stay, HttpError, localDate, messageOf, money, request, requestKey } from '../lib/api';
import { type Filters, type SearchSort, hasCenter, searchBody } from '../lib/search';

import { SearchTypeahead } from './SearchTypeahead';
import { type Destination } from '../lib/destinations';

type Props = { catalog: Catalog; ready: boolean; hosted: boolean; paymentsConfigured: boolean; onBook: () => void; onBackend: (value: string | null) => void };
type Selection = { quote: Quote; room: Room; key: string };
type Result = { query: ReturnType<typeof searchBody>; rooms: Room[]; nextOffset: number | null };
type SearchPage = { rooms: Room[]; nextOffset?: number | null };

export function Booking({ catalog, ready, hosted, paymentsConfigured, onBook, onBackend }: Props) {
  const [filters, setFilters] = useState<Filters>(() => ({
    country: '', city: '', q: '', checkIn: localDate(1), checkOut: localDate(3), guests: '2',
    minPrice: '', maxPrice: '', minRating: '', sort: 'price', nearby: false, radiusKm: '25',
  }));
  const [searched, setSearched] = useState<Result | null>(null);
  const [selection, setSelection] = useState<Selection | null>(null);
  const [searching, setSearching] = useState<'search' | 'more' | ''>('');
  const [quoting, setQuoting] = useState<number | null>(null);
  const [reserving, setReserving] = useState(false);
  const [problem, setProblem] = useState('');
  const [notice, setNotice] = useState('');
  const [now, setNow] = useState(Date.now);
  const queryRequest = useRef<AbortController | null>(null);
  const quoteRequest = useRef<AbortController | null>(null);
  const reserveBusy = useRef(false);
  const cities = catalog.cities.filter(c => !filters.country || c.countryCode === filters.country);
  const center = cities.find(c => String(c.id) === filters.city);
  const expired = !!selection && Date.parse(selection.quote.expiresAt) <= now;

  useEffect(() => () => { queryRequest.current?.abort(); quoteRequest.current?.abort(); }, []);
  useEffect(() => {
    if (!selection) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [selection]);

  function revise(change: Partial<Filters>) {
    if (reserveBusy.current) return;
    queryRequest.current?.abort();
    quoteRequest.current?.abort();
    setFilters(current => ({ ...current, ...change }));
    setSearching(''); setQuoting(null); setSearched(null); setSelection(null);
    setProblem(''); setNotice('');
  }

  async function search(append: boolean) {
    if (reserveBusy.current || (append && (queryRequest.current || !searched || searched.nextOffset === null))) return;
    queryRequest.current?.abort();
    if (!append) {
      quoteRequest.current?.abort();
      setSelection(null); setSearched(null); setQuoting(null);
    }
    const controller = new AbortController();
    queryRequest.current = controller;
    setSearching(append ? 'more' : 'search'); setProblem(''); setNotice('');
    try {
      const query = append && searched ? searched.query : searchBody(filters, center);
      const offset = append ? searched?.nextOffset ?? 0 : 0;
      const { data, backend } = await request<SearchPage>('/api/search', { body: { ...query, offset }, signal: controller.signal });
      if (controller.signal.aborted) return;
      const next = data.nextOffset;
      onBackend(backend);
      const rooms = [...new Map([...(append ? searched?.rooms ?? [] : []), ...data.rooms].map(room => [room.id, room])).values()];
      setSearched({ query, rooms, nextOffset: typeof next === 'number' && Number.isSafeInteger(next) && next > offset ? next : null });
    } catch (error) {
      if (!controller.signal.aborted) setProblem(messageOf(error));
    } finally {
      if (queryRequest.current === controller) { queryRequest.current = null; setSearching(''); }
    }
  }

  async function getQuote(room: Room) {
    if (reserveBusy.current || !searched || !ready || searching) return;
    quoteRequest.current?.abort();
    const controller = new AbortController();
    quoteRequest.current = controller;
    setQuoting(room.id); setSelection(null); setProblem(''); setNotice('');
    const {checkIn, checkOut, guests}: Stay = searched.query;
    try {
      const { data, backend } = await request<Quote>('/api/quotes', { body: { roomId: room.id, checkIn, checkOut, guests }, signal: controller.signal });
      if (controller.signal.aborted) return;
      onBackend(backend); setNow(Date.now()); setSelection({ room, quote: data, key: requestKey() });
    } catch (error) {
      if (!controller.signal.aborted) setProblem(messageOf(error));
    } finally {
      if (quoteRequest.current === controller) { quoteRequest.current = null; setQuoting(null); }
    }
  }

  async function reserve() {
    if (reserveBusy.current || !selection || !ready || !paymentsConfigured || Date.parse(selection.quote.expiresAt) <= Date.now()) return;
    reserveBusy.current = true; setReserving(true); setProblem(''); setNotice('');
    try {
      const { data, backend } = await request<{ id: string; status: string }>('/api/reservations', { body: { quoteId: selection.quote.id }, key: selection.key });
      onBackend(backend); setSelection(null);
      setNotice(hosted ? 'Reservation requested. Continue to Bank from the reservation when approval is available.' : `Reservation ${data.status}. Check its payment and email below.`);
      onBook();
    } catch (error) {
      if (error instanceof HttpError && [409, 410].includes(error.status)) onBook();
      setProblem(messageOf(error)); // An ambiguous retry uses the same key.
    } finally { reserveBusy.current = false; setReserving(false); }
  }

  function chooseCity(city: string) {
    if (hasCenter(cities.find(c => String(c.id) === city))) revise({ city });
    else revise({ city, nearby: false, sort: filters.sort === 'distance' ? 'price' : filters.sort });
  }

  function chooseDestination(destination: Destination) {
    const city = catalog.cities.find(c => c.id === destination.cityId && c.countryCode === destination.country);
    const country = catalog.countries.some(c => c.code === destination.country) ? destination.country : '';
    const nearby = filters.nearby && hasCenter(city);
    revise({
      country, city: city ? String(city.id) : '', q: destination.kind === 'listing' ? destination.query : '',
      nearby, sort: !nearby && filters.sort === 'distance' ? 'price' : filters.sort,
    });
  }

  return <section className="panel booking-panel" aria-labelledby="book-title">
    <div className="panel-head"><div><p className="eyebrow">02 / inventory</p><h2 id="book-title">Find a room</h2></div></div>
    {!paymentsConfigured && <p className="muted" role="status">Payments not configured. You can search rooms and get quotes, but this app’s operator must connect a Bank merchant account before you can reserve.</p>}
    <form className="stack" onSubmit={e => { e.preventDefault(); void search(false); }}>
      <fieldset className="booking-fields search-fields" disabled={reserving}>
        <SearchTypeahead value={filters.q} onChange={q => revise({q})} onSelect={chooseDestination} />
        <label className="search-location">Country <select aria-label="Country" value={filters.country} onChange={e => revise({
          country: e.target.value, city: '', nearby: false, sort: filters.sort === 'distance' ? 'price' : filters.sort,
        })}><option value="">All countries</option>{catalog.countries.map(v => <option key={v.code} value={v.code}>{v.name}</option>)}</select></label>
        <label className="search-location">{filters.nearby ? 'Center city' : 'City'} <select aria-label={filters.nearby ? 'Center city' : 'City'} value={filters.city} onChange={e => chooseCity(e.target.value)}>
          <option value="">All cities</option>
          {cities.map(v => <option key={v.id} value={v.id}>{v.name}{!filters.country ? ` (${v.countryCode})` : ''}</option>)}</select></label>
        <label>Check in <input type="date" required min={localDate()} value={filters.checkIn} onChange={e => revise({checkIn: e.target.value})} /></label>
        <label>Check out <input type="date" required min={filters.checkIn} value={filters.checkOut} onChange={e => revise({checkOut: e.target.value})} /></label>
        <label>Guests <input type="number" min="1" max="12" required value={filters.guests} onChange={e => revise({guests: e.target.value})} /></label>
      </fieldset>
      <details className="search-filters">
        <summary>Filters</summary>
        <fieldset className="grid-two filter-fields" disabled={reserving}>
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
      <button className="primary" type="submit" disabled={reserving}>{searching === 'search' ? 'Searching…' : 'Find rooms'}</button>
    </form>
    {problem && <p className="error" role="alert">{problem}</p>}
    {notice && <p className="success" role="status">{notice}</p>}
    {searched && <div className="results">
      <h3>{searched.rooms.length ? `${searched.rooms.length} ${searched.rooms.length === 1 ? 'room' : 'rooms'} shown` : 'No rooms match those filters'}</h3>
      {searched.rooms.map(room => <article className="room" key={room.id}>
        <div><h4>{room.name}</h4><p>Up to {room.capacity} guests{room.hostUsername ? ` · ${room.hostUsername}` : ''}
          {typeof room.rating === 'number' && Number.isFinite(room.rating) ? ` · ★ ${room.rating.toFixed(1)}${room.reviewCount ? ` (${room.reviewCount})` : ''}` : ''}
          {typeof room.distanceKm === 'number' && Number.isFinite(room.distanceKm) ? ` · ${room.distanceKm.toFixed(1)} km` : ''}
        </p></div>
        <div className="room-price"><strong>{money(room.amount ?? room.price, room.currency)}</strong><small>{room.amount === undefined ? ' per night' : ' stay estimate'}</small></div>
        <button type="button" className="secondary small" disabled={reserving || !!searching || !ready || quoting === room.id} onClick={() => void getQuote(room)}>
          {quoting === room.id ? 'Quoting…' : ready ? 'Get quote' : 'Account not ready'}
        </button>
      </article>)}
      {searched.nextOffset !== null && <button className="secondary small load-rooms" type="button" disabled={!!searching || reserving} onClick={() => void search(true)}>
        {searching === 'more' ? 'Loading…' : 'Load more rooms'}</button>}
    </div>}
    {selection && <div className="quote" aria-live="polite">
      <div><p className="eyebrow">Current quote</p><h3>{selection.room.name}</h3><p>{expired ? 'Quote expired. Request a new quote.' :
        Number.isFinite(Date.parse(selection.quote.expiresAt)) ? `Valid until ${new Date(selection.quote.expiresAt).toLocaleTimeString()}` : 'Server checks availability and expiry on reserve.'}</p></div>
      <strong>{money(selection.quote.amount, selection.quote.currency)}</strong>
      <button className="primary" type="button" disabled={!ready || expired || reserving || !paymentsConfigured} onClick={() => void reserve()}>
        {reserving ? 'Submitting…' : !paymentsConfigured ? 'Payments not configured' : ready ? 'Reserve room' : hosted ? 'Wait for your profile' : 'Wait for your account'}</button>
    </div>}
  </section>;
}
