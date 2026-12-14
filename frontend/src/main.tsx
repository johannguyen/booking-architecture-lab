import { useCallback, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Accounts } from './components/Accounts';
import { Booking } from './components/Booking';
import { Reservations } from './components/Reservations';
import { Scenarios } from './components/Scenarios';
import { type Account, type Catalog, accountReady, messageOf, request } from './lib/api';
import { type Identity, onPaymentReturn, signIn, signOut, startAuth } from './lib/auth';
import { bundledPayments, type PaymentSettings } from './lib/payments';
import './style.css';

function App() {
  const [payments, setPayments] = useState<PaymentSettings>(bundledPayments);
  const [identity, setIdentity] = useState<Identity | null>(null);
  const [checking, setChecking] = useState(true);
  const [authIssue, setAuthIssue] = useState('');
  const [authAction, setAuthAction] = useState(false);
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
  return <>
    <header className="bar"><div className="bar-inner">
      <span className="brand"><svg aria-hidden="true" width="25" height="25" viewBox="0 0 25 25" fill="none"><path d="M4 20h17M6 20V8l6.5-4L19 8v12M10 20v-6h5v6M9 10h1m5 0h1" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" /></svg>
        <span>Booking Architecture Lab</span></span>
      <div className="auth-controls">
        {backend && <span className="backend" aria-live="polite"><i aria-hidden="true" />{backend}</span>}
        {identity && <span className="identity" title={identity.username}>{identity.username}{identity.operator && ' · Operator'}</span>}
        {!checking && ((!authIssue || identity) && <button className="secondary small" type="button" disabled={authAction} onClick={() => void handleAuth()}>{identity ? 'Sign out' : 'Sign in'}</button>)}
      </div>
    </div></header>
    <main>
      <div className="hero">
        <p className="eyebrow">System design / booking</p>
        <h1>From room search<br className="mobile-break" /> to settlement.</h1>
        <p>Book a stay with simulated funds, or test what happens when part of the system fails.</p>
      </div>
      {authIssue && <p className="error" role="alert">{authIssue} <button type="button" className="text-button" onClick={() => window.location.reload()}>Retry sign-in setup</button></p>}
      {checking ? <section className="panel" role="status">Checking your sign-in…</section> :
        identity ? <Workspace operator={identity.operator} username={identity.username} payments={payments} paymentReturn={onPaymentReturn()} onBackend={reportBackend} /> : !authIssue &&
          <section className="panel signed-out"><h2>Sign in to the booking lab</h2><p className="muted">Use your Keycloak test identity to book rooms and run scenarios.</p>
            <button type="button" className="primary" disabled={authAction} onClick={() => void handleAuth()}>Sign in with Keycloak</button></section>}
    </main>
  </>;
}

function Workspace({ operator, username, payments, paymentReturn, onBackend }: { operator: boolean; username: string; payments: PaymentSettings; paymentReturn: boolean; onBackend: (value: string | null) => void }) {
  const [view, setView] = useState<'booking' | 'scenarios'>('booking');
  const [catalog, setCatalog] = useState<Catalog | null>(null);
  const [account, setAccount] = useState<Account | null>(null);
  const [catalogIssue, setCatalogIssue] = useState('');
  const [accountIssue, setAccountIssue] = useState('');
  const [accountLoading, setAccountLoading] = useState(true);
  const [reload, setReload] = useState(0);
  const [accountRevision, setAccountRevision] = useState(0);
  const [revision, setRevision] = useState(0);
  const refresh = useCallback(() => setRevision(x => x + 1), []);
  const refreshAccount = useCallback(() => setAccountRevision(x => x + 1), []);
  const ready = accountReady(account);
  const hosted = payments.paymentMode === 'hosted';
  const paymentsConfigured = payments.paymentMode === 'bundled' || payments.paymentsConfigured;

  useEffect(() => {
    const controller = new AbortController();
    const signal = controller.signal;
    setCatalogIssue('');
    request<Catalog>('/api/catalog', { signal }).then(({ data, backend }) => {
      if (!signal.aborted) { setCatalog(data); onBackend(backend); }
    }).catch(error => { if (!signal.aborted) setCatalogIssue(messageOf(error)); });
    return () => controller.abort();
  }, [onBackend, reload]);

  useEffect(() => {
    const controller = new AbortController();
    const signal = controller.signal;
    let pending = false;
    async function readAccount() {
      if (pending) return; pending = true;
      try {
        const { data, backend } = await request<{ accounts: Account[] }>('/api/accounts', { signal });
        if (!signal.aborted) { setAccount(data.accounts[0] ?? null); onBackend(backend); setAccountIssue(''); }
      } catch (error) { if (!signal.aborted) setAccountIssue(messageOf(error)); }
      finally { pending = false; if (!signal.aborted) setAccountLoading(false); }
    }
    void readAccount();
    const timer = account?.status === 'Pending' ? setInterval(() => { if (!document.hidden) void readAccount(); }, 1800) : undefined;
    return () => { controller.abort(); clearInterval(timer); };
  }, [onBackend, accountRevision, account?.status]);

  return <>
    <nav className="tabs" aria-label="Lab views">
      <button type="button" aria-pressed={view === 'booking'} onClick={() => setView('booking')}>Booking workspace</button>
      {!hosted && <button type="button" aria-pressed={view === 'scenarios'} onClick={() => setView('scenarios')}>Failure scenarios</button>}
    </nav>
    <div hidden={view !== 'booking'}>
      <div className="workspace">
        <div className="booking-side">
          {catalogIssue ? <section className="panel"><h2>Catalog unavailable</h2><p className="error" role="alert">{catalogIssue}</p><button className="secondary" type="button" onClick={() => setReload(x => x + 1)}>Retry</button></section>
            : catalog ? <Booking catalog={catalog} ready={ready} hosted={hosted} paymentsConfigured={paymentsConfigured} onBook={refresh} onBackend={onBackend} />
            : <section className="panel" role="status">Loading catalog…</section>}
        </div>
        <div className="account-side">
          <Accounts account={account} username={username} hosted={hosted} loading={accountLoading} issue={accountIssue} onRefresh={refreshAccount} onSave={next => {
            setAccount(next); refreshAccount();
          }} />
        </div>
        <Reservations rooms={catalog?.rooms ?? []} ready={ready} payments={payments} paymentReturn={paymentReturn && hosted} operator={operator} revision={revision} onRefresh={refresh} onBackend={onBackend} />
      </div>
    </div>
    {!hosted && <div hidden={view !== 'scenarios'}><Scenarios onBackend={onBackend} /></div>}
  </>;
}

const root = document.getElementById('root');
if (!root) throw new Error('Missing booking app root.');
createRoot(root).render(<App />);
