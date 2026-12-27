import {useState,type FormEvent} from 'react';
import {messageOf,request,requestKey} from '../../lib/api';
import type {ManageStayProps,RefundProps} from './types';

export type StayAction = 'messages'|'reviews'|'cancellations'|'payouts';

export function useRefundAction({reservationId,onRefresh,onBackend}: RefundProps) {
  const [confirm, setConfirm] = useState(false);
  const [pending, setPending] = useState(false);
  const [problem, setProblem] = useState('');
  const [key] = useState(requestKey);
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (pending) return;
    setPending(true); setProblem('');
    try {
      const { backend } = await request('/api/cancellations', {body: {reservationId}, key});
      onBackend(backend); onRefresh(); setConfirm(false);
    } catch (error) {
      setProblem(messageOf(error)); onRefresh();
    } finally { setPending(false); }
  }
  return {confirm,setConfirm,pending,problem,submit};
}

export function useManageStay({items, onRefresh, onBackend}: ManageStayProps) {
  const [reservation, setReservation] = useState('');
  const [type, setType] = useState<StayAction>('messages');
  const [text, setText] = useState('');
  const [stars, setStars] = useState('5');
  const [key, setKey] = useState(requestKey);
  const [pending, setPending] = useState(false);
  const [notice, setNotice] = useState('');
  const [problem, setProblem] = useState('');
  const target = reservation || items[0]?.id || '';
  async function submit(e: FormEvent<HTMLFormElement>) {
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
  }
  function changeReservation(value:string) { setReservation(value); setType('messages'); setKey(requestKey()); }
  function changeAction(value:StayAction) { setType(value); setKey(requestKey()); }
  function changeText(value:string) { setText(value); setKey(requestKey()); }
  function changeStars(value:string) { setStars(value); setKey(requestKey()); }
  return {type,text,stars,pending,notice,problem,target,changeReservation,changeAction,changeText,changeStars,submit};
}
