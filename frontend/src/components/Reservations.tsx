import { useEffect, useRef, useState } from 'react';
import { approvalUrl, type PaymentSettings } from '../lib/payments';
import { StayIcon } from './StayArt';
import { type Reservation, type Room, HttpError, localDate, messageOf, money, request, requestKey } from '../lib/api';

type Props = { rooms: Room[]; ready: boolean; operatorTools?: boolean; payments: PaymentSettings; paymentReturn: boolean; revision: number; onRefresh: () => void; onBackend: (value: string | null) => void };
const stateClass = (value: string | undefined) => {
  const v = value?.toLowerCase() ?? '';
  if (/pending|due|requested|scheduled/.test(v)) return 'pending';
  if (/fail|declin|cancel|reject|expired|return/.test(v)) return 'bad';
  if (/confirm|sent|paid|success|complete|settled|refunded/.test(v)) return 'good';
  return 'pending';
};
function State({ title, value }: { title: string; value: string }) {
  return <span className={'state ' + stateClass(value)}><span>{title}</span> {value?.replace(/([a-z])([A-Z])/g, '$1 $2') || '—'}</span>;
}
export function Reservations({ rooms, ready, operatorTools=false, payments, paymentReturn, revision, onRefresh, onBackend }: Props) {
  const [items, setItems] = useState<Reservation[]>([]);
  const [problem, setProblem] = useState('');
  const [loaded, setLoaded] = useState(false);
  const panel = useRef<HTMLElement>(null);
  useEffect(() => { if (paymentReturn) panel.current?.focus(); }, [paymentReturn]);
  useEffect(() => {
    setItems([]); setLoaded(false); setProblem('');
  }, [ready]);
  useEffect(() => {
    if (!ready) return;
    let active = true;
    let pending = false;
    const controller = new AbortController();
    async function refresh() {
      if (pending) return; pending = true;
      try {
        const { data, backend } = await request<{ reservations: Reservation[] }>('/api/reservations', { signal: controller.signal });
        if (active) { setItems(data.reservations); setProblem(''); setLoaded(true); onBackend(backend); }
      } catch (error) {
        if (active) { setProblem(messageOf(error)); setLoaded(true); }
      } finally { pending = false; }
    }
    void refresh();
    const timer = setInterval(() => { if (!document.hidden) void refresh(); }, 3500);
    return () => { active = false; controller.abort(); clearInterval(timer); };
  }, [ready, revision, onBackend]);
  return <section className="trips-page history-panel" id="reservations" ref={panel} tabIndex={paymentReturn?-1:undefined} aria-labelledby="history-title">
    <div className="trip-heading"><h1 id="history-title">{operatorTools?'Reservation tools':'My trips'}</h1>
      {ready&&<button className="secondary small" type="button" onClick={onRefresh}>Refresh</button>}</div>
    {paymentReturn&&<p className="payment-return" role="status">Payment status will update here.</p>}
    {problem&&<p className="error" role="alert">{problem}</p>}
    {!ready?<p className="guest-notice">Complete your profile to book and manage stays.</p>:
      !loaded?<p className="guest-progress" role="status">Loading trips…</p>:
      !items.length&&!problem?<div className="trip-empty"><StayIcon name="calendar"/><h2>No trips yet</h2></div>:null}
    <ul className="reservation-list">{items.map(r=>{
      const approve=approvalUrl(payments,r);
      const hosted=r.paymentMode==='hosted';
      const canRefund=hosted&&r.status==='Confirmed'&&!r.refundState&&(!r.payoutState||r.payoutState==='Scheduled');
      const roomName=r.roomName??rooms.find(room=>room.id===r.roomId)?.name;
      const guestStatus=r.refundState?r.refundState==='Settled'?'Refunded':'Refund requested':
        typeof approve==='string'?'Payment due':r.status==='PaymentPending'||r.status==='Pending'?'Pending confirmation':
        r.status;
      return <li className="reservation" key={r.id}>
        <div className="reserve-top"><div><h2>{roomName??'Stay #'+r.roomId}</h2>
          <p><StayIcon name="calendar"/><time dateTime={r.checkIn}>{r.checkIn}</time> to <time dateTime={r.checkOut}>{r.checkOut}</time></p>
        </div><strong>{money(r.amount,r.currency)}</strong></div>
        <div className="states"><span className={'state '+stateClass(guestStatus)}>{guestStatus.replace(/([a-z])([A-Z])/g,'$1 $2')}</span>
          {operatorTools&&<><State title="Payment" value={r.paymentState}/><State title="Email" value={r.emailState}/>
            {r.payoutState&&<State title="Host payout" value={r.payoutState}/>}</>}
        </div>
        <div className="trip-actions">
          {approve&&<a className="primary" href={approve} rel="noreferrer" referrerPolicy="no-referrer">Continue to Bank <StayIcon name="arrow"/></a>}
          {canRefund&&<RefundAction reservationId={r.id} onRefresh={onRefresh} onBackend={onBackend}/>}
        </div>
        <ReservationActions items={[r]} operator={operatorTools} onRefresh={onRefresh} onBackend={onBackend}/>
        {!!r.messages?.length&&<details><summary>Messages ({r.messages.length})</summary><ul className="message-list">
          {r.messages.map(m=><li key={m.sequence}>{m.text}</li>)}</ul></details>}
      </li>;
    })}</ul>
  </section>;
}
function RefundAction({reservationId, onRefresh, onBackend}: { reservationId: string; onRefresh: () => void; onBackend: Props['onBackend'] }) {
  const [confirm, setConfirm] = useState(false);
  const [pending, setPending] = useState(false);
  const [problem, setProblem] = useState('');
  const [key] = useState(requestKey);
  if (!confirm) return <button type="button" className="secondary small" onClick={() => setConfirm(true)}>Cancel and refund</button>;
  return <form className="stack" onSubmit={async e => {
    e.preventDefault();
    if (pending) return;
    setPending(true); setProblem('');
    try {
      const { backend } = await request('/api/cancellations', {body: {reservationId}, key});
      onBackend(backend); onRefresh(); setConfirm(false);
    } catch (error) {
      setProblem(messageOf(error)); onRefresh();
    } finally { setPending(false); }
  }}>
    <p>Cancel this stay and return the payment to the original bank account?</p>
    <div className="states">
      <button type="submit" className="primary small" disabled={pending}>{pending ? 'Requesting…' : 'Confirm refund'}</button>
      <button type="button" className="secondary small" disabled={pending} onClick={() => setConfirm(false)}>Keep booking</button>
    </div>
    {problem && <p className="error" role="alert">{problem}</p>}
  </form>;
}
type ActionProps = { items: Reservation[]; operator: boolean; onRefresh: () => void; onBackend: Props['onBackend'] };
function ReservationActions({items, operator, onRefresh, onBackend}: ActionProps) {
  const [reservation, setReservation] = useState('');
  const [type, setType] = useState('messages');
  const [text, setText] = useState('');
  const [stars, setStars] = useState('5');
  const [key, setKey] = useState(requestKey);
  const [pending, setPending] = useState(false);
  const [notice, setNotice] = useState('');
  const [problem, setProblem] = useState('');
  const target = reservation || items[0]?.id || '';
  return <details>
    <summary>Manage stay</summary>
    {!items.length ? <p className="muted">Reserve a room first.</p> : <form className="stack" onSubmit={async e => {
      e.preventDefault(); if (pending || !target) return;
      setPending(true); setProblem(''); setNotice('');
      try {
        const body = type === 'messages' ? { reservationId: target, text: text.trim() }:
          type === 'reviews' ? { reservationId: target, stars: Number(stars) } : { reservationId: target };
        const { backend } = await request<unknown>('/api/' + type, { body, key });
        onBackend(backend); onRefresh(); setKey(requestKey()); setNotice(type==='messages'?'Message sent.':type==='reviews'?'Review submitted.':'Request received.');
        if (type === 'messages') setText('');
      } catch (error) { setProblem(messageOf(error)); }
      finally { setPending(false); }
    }}>
      {items.length>1&&<label>Reservation <select aria-label="Reservation" value={target} onChange={e => { setReservation(e.target.value); setType('messages'); setKey(requestKey()); }} disabled={pending}>
        {items.map(item => <option value={item.id} key={item.id}>{item.roomId} · {item.id}</option>)}</select></label>}
      <label>Action <select aria-label="Action" value={type} onChange={e => { setType(e.target.value); setKey(requestKey()); }} disabled={pending}>
        <option value="messages">Send message</option><option value="reviews">Submit review</option>
        {items.find(item => item.id === target)?.paymentMode !== 'hosted' && <>
          <option value="cancellations">Cancel reservation</option>{operator && <option value="payouts">Request host payout</option>}
        </>}
      </select></label>
      {type === 'messages' && <label>Message <textarea value={text} required maxLength={1000} disabled={pending} onChange={e => { setText(e.target.value); setKey(requestKey()); }} /></label>}
      {type === 'reviews' && <label>Stars <select aria-label="Stars" value={stars} disabled={pending} onChange={e => { setStars(e.target.value); setKey(requestKey()); }}>
        {[1,2,3,4,5].map(x => <option value={x} key={x}>{x}</option>)}</select></label>}
      <button type="submit" className="secondary" disabled={pending}>{pending?'Submitting…':type==='messages'?'Send message':type==='reviews'?'Submit review':'Submit request'}</button>
      {problem && <p className="error" role="alert">{problem}</p>}{notice && <p className="success" role="status">{notice}</p>}
    </form>}
  </details>;
}
export function Pricing({ rooms, onBackend }: { rooms: Room[]; onBackend: Props['onBackend'] }) {
  const [room, setRoom] = useState('');
  const [date, setDate] = useState(localDate(1));
  const [price, setPrice] = useState('100');
  const [version, setVersion] = useState('0');
  const [result, setResult] = useState<string>('');
  const [problem, setProblem] = useState<string>('');
  const [pending, setPending] = useState(false);
  return <details><summary>Nightly pricing</summary><form className="stack" onSubmit={async e => {
    e.preventDefault(); if (pending) return;
    setPending(true); setProblem(''); setResult('');
    try {
      const { data, backend } = await request<{ version?: number }>('/api/pricing', { body: { roomId: Number(room), date, price: Math.round(Number(price) * 100), version: Number(version) } });
      onBackend(backend); setResult(`Price updated${typeof data.version === 'number' ? `. New version: ${data.version}` : ''}.`);
      if (typeof data.version === 'number') setVersion(String(data.version));
    } catch (error) {
      if (error instanceof HttpError && error.status === 409 && typeof error.details.version === 'number') {
        setProblem(`${error.message} Current version: ${error.details.version}.`);
      } else setProblem(messageOf(error));
    } finally { setPending(false); }
  }}>
    <label>Room <select aria-label="Room" value={room} onChange={e => { setRoom(e.target.value); setVersion('0'); }} required><option value="" disabled>Choose room</option>
      {rooms.map(r => <option key={r.id} value={r.id}>{r.name}</option>)}</select></label>
    <label>Night <input type="date" required value={date} onChange={e => { setDate(e.target.value); setVersion('0'); }} /></label>
    <div className="grid-two"><label>New price (room currency) <input type="number" step=".01" min="0.01" value={price} required onChange={e => setPrice(e.target.value)} /></label>
      <label>Expected version <input type="number" min="0" value={version} required onChange={e => setVersion(e.target.value)} /></label></div>
    <button className="secondary" type="submit" disabled={pending}>{pending ? 'Updating…' : 'Update price'}</button>
    {problem && <p className="error" role="alert">{problem}</p>}{result && <p className="success" role="status">{result}</p>}
  </form></details>;
}
