import { useEffect, useRef } from 'react';
import { approvalUrl } from '../lib/payments';
import { StayIcon } from './StayArt';
import { money } from '../lib/api';
import { RefundAction, ReservationActions } from '../features/trips/TripActions';
import type { TripsProps } from '../features/trips/types';
import { useReservations } from '../features/trips/useReservations';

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
export function Reservations({ rooms, ready, operatorTools=false, payments, paymentReturn, revision, onRefresh, onBackend }: TripsProps) {
  const panel = useRef<HTMLElement>(null);
  useEffect(() => { if (paymentReturn) panel.current?.focus(); }, [paymentReturn]);
  const {items,problem,loaded}=useReservations({ready,revision,onBackend});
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
