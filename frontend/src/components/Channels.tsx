import { useState } from 'react';
import { type Room, localDate, messageOf, request } from '../lib/api';

type ChannelRequest = { roomId: number; reference: string; checkIn: string; checkOut: string; state: string };
export function Channels({rooms, onBackend}: { rooms: Room[]; onBackend: (value: string | null) => void }) {
  const [room, setRoom] = useState('');
  const [reference, setReference] = useState('');
  const [checkIn, setCheckIn] = useState(localDate(1));
  const [checkOut, setCheckOut] = useState(localDate(3));
  const [requests, setRequests] = useState<ChannelRequest[]>([]);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  async function refresh() {
    const { data, backend } = await request<{ requests: ChannelRequest[] }>('/api/channels');
    setRequests(data.requests); onBackend(backend);
  }
  async function perform(task: () => Promise<void>) {
    if (busy) return;
    setBusy(true); setError('');
    try { await task(); } catch (error) { setError(messageOf(error)); } finally { setBusy(false); }
  }
  return <details onToggle={e => { if (e.currentTarget.open) void perform(refresh); }}>
    <summary>External booking channel</summary>
    <form className="stack" onSubmit={e => {
      e.preventDefault(); setNotice('');
      void perform(async () => {
        if (checkOut <= checkIn) throw new Error('Choose a check-out date after check-in.');
        const { data, backend } = await request<{ state: string }>('/api/channels', { body: { roomId: Number(room), reference: reference.trim(), checkIn, checkOut } });
        onBackend(backend); setNotice(`Channel request: ${data.state}`); await refresh();
      });
    }}>
      <label>Room <select aria-label="Room" value={room} onChange={e => setRoom(e.target.value)} required><option value="" disabled>Choose room</option>
        {rooms.map(r => <option key={r.id} value={r.id}>{r.name}</option>)}</select></label>
      <label>External reference <input required value={reference} maxLength={70} onChange={e => setReference(e.target.value)} placeholder="partner-001" /></label>
      <div className="grid-two"><label>Check in <input type="date" required value={checkIn} onChange={e => setCheckIn(e.target.value)} /></label>
        <label>Check out <input type="date" required value={checkOut} onChange={e => setCheckOut(e.target.value)} /></label></div>
      <button className="secondary" type="submit" disabled={busy}>{busy ? 'Working…' : 'Submit channel booking'}</button>
    </form>
    {error && <p className="error" role="alert">{error}</p>}{notice && <p className="success" role="status">{notice}</p>}
    {!!requests.length && <ul className="reservation-list">{requests.map(r => <li className="reservation" key={r.reference}>
      <strong>{r.reference}</strong> · {r.state}<p className="muted">{rooms.find(room => room.id === r.roomId)?.name ?? r.roomId} · {r.checkIn} to {r.checkOut}</p>
    </li>)}</ul>}
  </details>;
}
