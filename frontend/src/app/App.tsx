import { onPaymentReturn } from '../lib/auth';
import { Landscape, StayIcon } from '../components/StayArt';
import { Workspace } from './Workspace';
import { type GuestView, useAppSession } from './useAppSession';

export function App() {
  const { payments, identity, checking, authIssue, authAction, view, setView, backend, reportBackend, handleAuth } = useAppSession();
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
