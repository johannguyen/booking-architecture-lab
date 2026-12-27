import { useEffect, useRef, useState } from 'react';
import { type Catalog, type Quote, type Room, type Stay, HttpError, localDate, messageOf, request, requestKey } from '../lib/api';
import { type Filters, hasCenter, searchBody } from '../lib/search';
import { type Destination } from '../lib/destinations';

export type BookingProps = { catalog: Catalog; ready: boolean; hosted: boolean; paymentsConfigured: boolean; onProfile: () => void; onBook: () => void; onBackend: (value: string | null) => void };
type Selection = { quote: Quote; room: Room; key: string };
type Result = { query: ReturnType<typeof searchBody>; rooms: Room[]; nextOffset: number | null };
type SearchPage = { rooms: Room[]; nextOffset?: number | null };

export function useBooking({ catalog, ready, hosted, paymentsConfigured, onBook, onBackend }: Omit<BookingProps, 'onProfile'>) {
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
  const checkoutDialog = useRef<HTMLDialogElement>(null);
  const resultsHeading = useRef<HTMLHeadingElement>(null);
  const cities = catalog.cities.filter(c => !filters.country || c.countryCode === filters.country);
  const center = cities.find(c => String(c.id) === filters.city);
  const expired = !!selection && Date.parse(selection.quote.expiresAt) <= now;

  useEffect(() => () => { queryRequest.current?.abort(); quoteRequest.current?.abort(); }, []);
  useEffect(() => {
    if (!selection) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [selection]);

  useEffect(() => {
    const dialog = checkoutDialog.current;
    if (selection && dialog && !dialog.open) dialog.showModal();
  }, [selection]);

  function closeQuote() { if (!reserveBusy.current) setSelection(null); }

  function revise(change: Partial<Filters>) {
    if (reserveBusy.current) return;
    queryRequest.current?.abort();
    quoteRequest.current?.abort();
    setFilters(current => ({ ...current, ...change }));
    setSearching(''); setQuoting(null); setSearched(null); setSelection(null);
    setProblem(''); setNotice('');
  }

  async function search(append: boolean, override?: Filters, overrideCenter?: typeof center) {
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
      const query = append && searched ? searched.query : searchBody(override??filters, override?overrideCenter:center);
      const offset = append ? searched?.nextOffset ?? 0 : 0;
      const { data, backend } = await request<SearchPage>('/api/search', { body: { ...query, offset }, signal: controller.signal });
      if (controller.signal.aborted) return;
      const next = data.nextOffset;
      onBackend(backend);
      const rooms = [...new Map([...(append ? searched?.rooms ?? [] : []), ...data.rooms].map(room => [room.id, room])).values()];
      setSearched({ query, rooms, nextOffset: typeof next === 'number' && Number.isSafeInteger(next) && next > offset ? next : null });
      if(!append) window.requestAnimationFrame(()=>resultsHeading.current?.focus());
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
      setNotice(hosted ? 'Continue to Bank from My trips to pay.' : `Reservation ${data.status.toLowerCase()}.`);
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

  const featured = Array.from(new Map(catalog.rooms.flatMap(room=>{
    const location=catalog.cities.find(city=>city.id===room.cityId);
    return location?[[location.id, location] as const]:[];
  })).values()).slice(0,3);
  function openCity(city:typeof center) {
    if(!city)return;
    const next={...filters,country:city.countryCode,city:String(city.id),q:'',nearby:false,
      sort:filters.sort==='distance'?'price' as const:filters.sort};
    revise(next);void search(false,next,city);
  }
  return { filters, searched, selection, searching, quoting, reserving, problem, notice, expired,
    checkoutDialog, resultsHeading, cities, center, featured, closeQuote, revise, search, getQuote,
    reserve, chooseCity, chooseDestination, openCity };
}
