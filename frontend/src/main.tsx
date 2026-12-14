import { useCallback, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Accounts } from './components/Accounts';
import { Booking } from './components/Booking';
import { Pricing, Reservations } from './components/Reservations';
import { Scenarios } from './components/Scenarios';
import { type Account, type Catalog, accountReady, messageOf, request } from './lib/api';
import { type Identity, onPaymentReturn, signIn, signOut, startAuth } from './lib/auth';
import { bundledPayments, type PaymentSettings } from './lib/payments';
import { Channels } from './components/Channels';
import { Landscape, StayIcon } from './components/StayArt';
import './style.css';
import './guest.css';

type GuestView = 'explore' | 'trips' | 'profile' | 'operator';

function App() {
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
  const menu = identity ? [
    ['explore','Explore'],['trips','My trips'],['profile','Profile'],
    ...(identity.operator ? [['operator','Operator']] : []),
  ] as [GuestView,string][] : [];
  return <>
    <header className="bar guest-header">
      <div className="bar-inner">
        <a href="/" className="brand" aria-label="Stays home"><span className="stay-mark"><StayIcon name="home"/></span>Stays</a>
        {!!identity&&<nav aria-label="Booking navigation" className="guest-nav">
          {menu.map(([key,label])=><button type="button" aria-current={view===key?'page':undefined} key={key} onClick={()=>setView(key)}>{label}</button>)}
        </nav>}
        <div className="auth-controls">
          {identity&&<span className="guest-user" aria-hidden="true">{identity.username.slice(0,2).toUpperCase()}</span>}
          {!checking&&!authIssue&&<button className="secondary small" type="button" disabled={authAction}
            onClick={()=>void handleAuth()}>{identity?'Sign out':'Sign in'}</button>}
        </div>
      </div>
    </header>
    <main className="guest-main">
      {authIssue&&<p className="error guest-error" role="alert">{authIssue} <button type="button" className="text-button" onClick={()=>window.location.reload()}>Retry</button></p>}
      {checking?<p className="guest-progress" role="status">Loading…</p>:
       identity?<Workspace operator={identity.operator} username={identity.username} payments={payments}
         paymentReturn={onPaymentReturn()} onBackend={reportBackend} view={view} setView={setView}/>:!authIssue&&
         <section className="stay-hero stay-hero-signed-out">
           <Landscape variant={0}/>
           <div className="stay-hero-content"><h1>Find your next stay</h1>
             <button type="button" className="primary" disabled={authAction} onClick={()=>void handleAuth()}>Sign in to browse</button>
           </div>
         </section>}
      {identity?.operator&&view==='operator'&&backend&&<p className="muted operator-backend">Backend: {backend}</p>}
    </main>
  </>;
}

function Workspace({ operator, username, payments, paymentReturn, onBackend, view, setView }: { operator: boolean; username: string; payments: PaymentSettings; paymentReturn: boolean; onBackend: (value: string | null) => void; view: GuestView; setView: (view:GuestView)=>void }) {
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
    <div hidden={view!=='explore'}>
      <section className="stay-hero"><Landscape variant={0}/><div className="stay-hero-content"><h1>Find your next stay</h1></div></section>
      {catalogIssue?<section className="panel"><h2>Stays unavailable</h2><p className="error" role="alert">{catalogIssue}</p>
        <button className="secondary" type="button" onClick={()=>setReload(x=>x+1)}>Retry</button></section>
        :catalog?<Booking catalog={catalog} ready={ready} hosted={hosted} paymentsConfigured={paymentsConfigured}
          onProfile={()=>setView('profile')} onBook={()=>{refresh();setView('trips');}} onBackend={onBackend}/>
        :<p className="guest-progress" role="status">Loading stays…</p>}
    </div>
    <div hidden={view!=='profile'} className="guest-column">
      <Accounts account={account} username={username} hosted={hosted} loading={accountLoading} issue={accountIssue}
        onRefresh={refreshAccount} onSave={next=>{setAccount(next);refreshAccount();}}/>
    </div>
    {view==='trips'&&<Reservations rooms={catalog?.rooms??[]} ready={ready} payments={payments}
      paymentReturn={paymentReturn&&hosted} revision={revision} onRefresh={refresh} onBackend={onBackend}/>}
    {operator&&view==='operator'&&<div className="operator-grid">
      <section className="panel"><h2>Property management</h2><Pricing rooms={catalog?.rooms??[]} onBackend={onBackend}/>
        <Channels rooms={catalog?.rooms??[]} onBackend={onBackend}/></section>
      {!hosted&&<Scenarios onBackend={onBackend}/>}
      <Reservations rooms={catalog?.rooms??[]} ready={ready} payments={payments} operatorTools paymentReturn={false}
        revision={revision} onRefresh={refresh} onBackend={onBackend}/>
    </div>}
  </>;
}

const root=document.getElementById('root');
if(!root) throw new Error('Missing booking app root.');
createRoot(root).render(<App/>);
