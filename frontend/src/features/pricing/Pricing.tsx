import type {Room} from '../../lib/api';
import {useNightlyPricing} from './useNightlyPricing';

export function Pricing({rooms,onBackend}: {rooms:Room[];onBackend:(value: string | null) => void}) {
  const {room,date,price,setPrice,version,setVersion,result,problem,pending,submit,changeRoom,changeDate}=useNightlyPricing(onBackend);
  return <details><summary>Nightly pricing</summary><form className="stack" onSubmit={submit}>
    <label>Room <select aria-label="Room" value={room} onChange={e => changeRoom(e.target.value)} required><option value="" disabled>Choose room</option>
      {rooms.map(r => <option key={r.id} value={r.id}>{r.name}</option>)}</select></label>
    <label>Night <input type="date" required value={date} onChange={e => changeDate(e.target.value)} /></label>
    <div className="grid-two"><label>New price (room currency) <input type="number" step=".01" min="0.01" value={price} required onChange={e => setPrice(e.target.value)} /></label>
      <label>Expected version <input type="number" min="0" value={version} required onChange={e => setVersion(e.target.value)} /></label></div>
    <button className="secondary" type="submit" disabled={pending}>{pending ? 'Updating…' : 'Update price'}</button>
    {problem && <p className="error" role="alert">{problem}</p>}{result && <p className="success" role="status">{result}</p>}
  </form></details>;
}
