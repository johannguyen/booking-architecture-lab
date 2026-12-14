import { useEffect, useRef, useState } from 'react';
import { type Catalog, type Quote, type Room, type Stay, HttpError, localDate, messageOf, money, request, requestKey } from '../lib/api';

type Props = { catalog: Catalog; ready: boolean; hosted: boolean; onBook: () => void; onBackend: (value: string | null) => void };
type Selection = { quote: Quote; room: Room; key: string };
export function Booking({ catalog, ready, hosted, onBook, onBackend }: Props) {
  const [country, setCountry] = useState(catalog.countries[0]?.code ?? '');
  const [city, setCity] = useState(String(catalog.cities.find(c => c.countryCode === country)?.id ?? ''));
  const [checkIn, setCheckIn] = useState(localDate(1));
  const [checkOut, setCheckOut] = useState(localDate(3));
  const [guests, setGuests] = useState('2');
  const [searched, setSearched] = useState<{ stay: Stay; rooms: Room[] } | null>(null);
  const [selection, setSelection] = useState<Selection | null>(null);
  const [running, setRunning] = useState('');
  const [problem, setProblem] = useState('');
  const [notice, setNotice] = useState('');
  const [now, setNow] = useState(Date.now);
  const busy = useRef(false);
  const cities = catalog.cities.filter(c => c.countryCode === country);
  const expired = !!selection && Date.parse(selection.quote.expiresAt) <= now;

  useEffect(() => {
    if (!selection) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [selection]);

  function clearSearch() {
    setSearched(null); setSelection(null); setProblem(''); setNotice('');
  }
  async function perform(label: string, operation: () => Promise<void>) {
    if (busy.current) return;
    busy.current = true; setRunning(label); setProblem(''); setNotice('');
    try { await operation(); }
    catch (error) { setProblem(messageOf(error)); }
    finally { busy.current = false; setRunning(''); }
  }

  return <section className="panel booking-panel" aria-labelledby="book-title">
    <div className="panel-head"><div><p className="eyebrow">02 / inventory</p><h2 id="book-title">Find a room</h2></div>
      <span className="subtle-chip">Search → quote → reserve</span></div>
    <form className="stack" onSubmit={e => {
      e.preventDefault();
      void perform('search', async () => {
        setSearched(null); setSelection(null);
        if (!city || checkOut <= checkIn) throw new Error('Choose a city and a check-out date after check-in.');
        const stay = { checkIn, checkOut, guests: Number(guests) };
        const { data, backend } = await request<{ rooms: Room[] }>('/api/search', { body: { cityId: Number(city), ...stay } });
        onBackend(backend);
        setSearched({ stay, rooms: data.rooms });
      });
    }}>
      <fieldset className="booking-fields" disabled={!!running}>
        <label>Country <select aria-label="Country" value={country} required onChange={e => {
          const value = e.target.value; setCountry(value); setCity(String(catalog.cities.find(c => c.countryCode === value)?.id ?? '')); clearSearch();
        }}><option value="" disabled>Choose country</option>{catalog.countries.map(v => <option key={v.code} value={v.code}>{v.name}</option>)}</select></label>
        <label>City <select aria-label="City" value={city} required onChange={e => { setCity(e.target.value); clearSearch(); }}><option value="" disabled>Choose city</option>
          {cities.map(v => <option key={v.id} value={v.id}>{v.name}</option>)}</select></label>
        <label>Check in <input type="date" required min={localDate()} value={checkIn} onChange={e => { setCheckIn(e.target.value); clearSearch(); }} /></label>
        <label>Check out <input type="date" required min={checkIn} value={checkOut} onChange={e => { setCheckOut(e.target.value); clearSearch(); }} /></label>
        <label>Guests <input type="number" min="1" max="12" required value={guests} onChange={e => { setGuests(e.target.value); clearSearch(); }} /></label>
      </fieldset>
      <button className="primary" type="submit" disabled={!city || !!running}>{running === 'search' ? 'Searching…' : 'Find rooms'}</button>
    </form>
    {problem && <p className="error" role="alert">{problem}</p>}
    {notice && <p className="success" role="status">{notice}</p>}
    {searched && <div className="results">
      <h3>{searched.rooms.length ? `${searched.rooms.length} matching ${searched.rooms.length === 1 ? 'room' : 'rooms'}` : 'No rooms match those dates'}</h3>
      {searched.rooms.map(room => <article className="room" key={room.id}>
        <div><h4>{room.name}</h4><p>Up to {room.capacity} guests{room.hostUsername ? ` · ${room.hostUsername}` : ''}</p></div>
        <div className="room-price"><strong>{money(room.amount ?? room.price, room.currency)}</strong><small>{room.amount === undefined ? ' per night' : ' stay estimate'}</small></div>
        <button type="button" className="secondary small" disabled={!!running || !ready} onClick={() => void perform(String(room.id), async () => {
          setSelection(null);
          const { data, backend } = await request<Quote>('/api/quotes', { body: { roomId: room.id, ...searched.stay } });
          onBackend(backend); setNow(Date.now()); setSelection({ room, quote: data, key: requestKey() });
        })}>{running === String(room.id) ? 'Quoting…' : ready ? 'Get quote' : 'Account not ready'}</button>
      </article>)}
    </div>}
    {selection && <div className="quote" aria-live="polite">
      <div><p className="eyebrow">Current quote</p><h3>{selection.room.name}</h3><p>{expired ? 'Quote expired. Request a new quote.' :
        Number.isFinite(Date.parse(selection.quote.expiresAt)) ? `Valid until ${new Date(selection.quote.expiresAt).toLocaleTimeString()}` : 'Server checks availability and expiry on reserve.'}</p></div>
      <strong>{money(selection.quote.amount, selection.quote.currency)}</strong>
      <button className="primary" type="button" disabled={!ready || expired || !!running} onClick={() => void perform('reserve', async () => {
        try {
          const { data, backend } = await request<{ id: string; status: string }>('/api/reservations', { body: { quoteId: selection.quote.id }, key: selection.key });
          onBackend(backend); setSelection(null); setNotice(hosted ? 'Reservation requested. Continue to Bank from the reservation when approval is available.' : `Reservation ${data.status}. Check its payment and email below.`); onBook();
        } catch (error) {
          if (error instanceof HttpError && [409, 410].includes(error.status)) onBook();
          throw error; // Retrying keeps the same idempotency key.
        }
      })}>{running === 'reserve' ? 'Submitting…' : ready ? 'Reserve room' : hosted ? 'Wait for your profile' : 'Wait for your account'}</button>
    </div>}
  </section>;
}
