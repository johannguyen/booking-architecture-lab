import {useState,type FormEvent} from 'react';
import {HttpError,localDate,messageOf,request} from '../../lib/api';

export function useNightlyPricing(onBackend: (value: string | null) => void) {
  const [room, setRoom] = useState('');
  const [date, setDate] = useState(localDate(1));
  const [price, setPrice] = useState('100');
  const [version, setVersion] = useState('0');
  const [result, setResult] = useState<string>('');
  const [problem, setProblem] = useState<string>('');
  const [pending, setPending] = useState(false);
  async function submit(e: FormEvent<HTMLFormElement>) {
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
  }
  function changeRoom(value:string) { setRoom(value); setVersion('0'); }
  function changeDate(value:string) { setDate(value); setVersion('0'); }
  return {room,date,price,setPrice,version,setVersion,result,problem,pending,submit,changeRoom,changeDate};
}
