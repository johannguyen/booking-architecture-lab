import { useCallback, useEffect, useState } from 'react';
import { messageOf } from '../lib/api';
import { type Identity, onPaymentReturn, signIn, signOut, startAuth } from '../lib/auth';
import { bundledPayments, type PaymentSettings } from '../lib/payments';

export type GuestView = 'explore' | 'trips' | 'profile' | 'operator';

export function useAppSession() {
  const [payments, setPayments] = useState<PaymentSettings>(bundledPayments);
  const [identity, setIdentity] = useState<Identity | null>(null);
  const [checking, setChecking] = useState(true);
  const [authIssue, setAuthIssue] = useState('');
  const [authAction, setAuthAction] = useState(false);
  const [view, setView] = useState<GuestView>(()=>onPaymentReturn()?'trips':'explore');
  const [backend, setBackend] = useState('');
  const reportBackend = useCallback((value: string | null) => { if (value) setBackend(value); }, []);

  useEffect(() => {
    let active = true;
    // Remove the previous demo's account secret if upgrading from that build.
    try { localStorage.removeItem('booking-lab.account.v1'); } catch { /* Storage may be disabled. */ }
    void startAuth(() => { if (active) { setIdentity(null); setBackend(''); setAuthAction(false); } })
      .then(result => { if (active) { setIdentity(result.identity); setPayments(result.payments); } })
      .catch(error => { if (active) setAuthIssue(error instanceof Error ? error.message : 'Keycloak sign-in is unavailable.'); })
      .finally(() => { if (active) setChecking(false); });
    return () => { active = false; };
  }, []);

  async function handleAuth() {
    setAuthAction(true); setAuthIssue('');
    try { await (identity ? signOut() : signIn()); }
    catch (error) { setAuthIssue(messageOf(error)); }
    finally { setAuthAction(false); }
  }
  return { payments, identity, checking, authIssue, authAction, view, setView, backend, reportBackend, handleAuth };
}
