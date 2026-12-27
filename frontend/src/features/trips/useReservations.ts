import {useEffect,useState} from 'react';
import {type Reservation,messageOf,request} from '../../lib/api';
import type {TripsProps} from './types';

export function useReservations({ready,revision,onBackend}:Pick<TripsProps,'ready'|'revision'|'onBackend'>) {
  const [items, setItems] = useState<Reservation[]>([]);
  const [problem, setProblem] = useState('');
  const [loaded, setLoaded] = useState(false);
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
  return {items,problem,loaded};
}
