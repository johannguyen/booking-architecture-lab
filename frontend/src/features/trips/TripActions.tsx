import type {ManageStayProps,RefundProps} from './types';
import {type StayAction,useManageStay,useRefundAction} from './useTripActions';

export function RefundAction(props: RefundProps) {
  const {confirm,setConfirm,pending,problem,submit}=useRefundAction(props);
  if (!confirm) return <button type="button" className="secondary small" onClick={() => setConfirm(true)}>Cancel and refund</button>;
  return <form className="stack" onSubmit={submit}>
    <p>Cancel this stay and return the payment to the original bank account?</p>
    <div className="states">
      <button type="submit" className="primary small" disabled={pending}>{pending ? 'Requesting…' : 'Confirm refund'}</button>
      <button type="button" className="secondary small" disabled={pending} onClick={() => setConfirm(false)}>Keep booking</button>
    </div>
    {problem && <p className="error" role="alert">{problem}</p>}
  </form>;
}

export function ReservationActions(props: ManageStayProps) {
  const {items,operator}=props;
  const {type,text,stars,pending,notice,problem,target,changeReservation,changeAction,changeText,changeStars,submit}=useManageStay(props);
  return <details>
    <summary>Manage stay</summary>
    {!items.length ? <p className="muted">Reserve a room first.</p> : <form className="stack" onSubmit={submit}>
      {items.length>1&&<label>Reservation <select aria-label="Reservation" value={target} onChange={e => changeReservation(e.target.value)} disabled={pending}>
        {items.map(item => <option value={item.id} key={item.id}>{item.roomId} · {item.id}</option>)}</select></label>}
      <label>Action <select aria-label="Action" value={type} onChange={e => changeAction(e.target.value as StayAction)} disabled={pending}>
        <option value="messages">Send message</option><option value="reviews">Submit review</option>
        {items.find(item => item.id === target)?.paymentMode !== 'hosted' && <>
          <option value="cancellations">Cancel reservation</option>{operator && <option value="payouts">Request host payout</option>}
        </>}
      </select></label>
      {type === 'messages' && <label>Message <textarea value={text} required maxLength={1000} disabled={pending} onChange={e => changeText(e.target.value)} /></label>}
      {type === 'reviews' && <label>Stars <select aria-label="Stars" value={stars} disabled={pending} onChange={e => changeStars(e.target.value)}>
        {[1,2,3,4,5].map(x => <option value={x} key={x}>{x}</option>)}</select></label>}
      <button type="submit" className="secondary" disabled={pending}>{pending?'Submitting…':type==='messages'?'Send message':type==='reviews'?'Submit review':'Submit request'}</button>
      {problem && <p className="error" role="alert">{problem}</p>}{notice && <p className="success" role="status">{notice}</p>}
    </form>}
  </details>;
}
