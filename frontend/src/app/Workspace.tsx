import { Accounts } from '../components/Accounts';
import { Booking } from '../components/Booking';
import { Channels } from '../components/Channels';
import { Reservations } from '../components/Reservations';
import { Pricing } from '../features/pricing/Pricing';
import { Scenarios } from '../components/Scenarios';
import { Landscape } from '../components/StayArt';
import { type PaymentSettings } from '../lib/payments';
import { type GuestView } from './useAppSession';
import { useWorkspace } from './useWorkspace';

type Props = { operator: boolean; username: string; payments: PaymentSettings; paymentReturn: boolean; onBackend: (value: string | null) => void; view: GuestView; setView: (view:GuestView)=>void };

export function Workspace({ operator, username, payments, paymentReturn, onBackend, view, setView }: Props) {
  const { catalog, account, catalogIssue, accountIssue, accountLoading, revision, refresh, refreshAccount, retryCatalog, saveAccount, ready, hosted, paymentsConfigured } = useWorkspace(payments, onBackend);
  return <>
    <div hidden={view!=='explore'}>
      <section className="stay-hero"><Landscape variant={0}/><div className="stay-hero-content"><h1>Find your next stay</h1></div></section>
      {catalogIssue?<section className="panel"><h2>Stays unavailable</h2><p className="error" role="alert">{catalogIssue}</p>
        <button className="secondary" type="button" onClick={retryCatalog}>Retry</button></section>
        :catalog?<Booking catalog={catalog} ready={ready} hosted={hosted} paymentsConfigured={paymentsConfigured}
          onProfile={()=>setView('profile')} onBook={()=>{refresh();setView('trips');}} onBackend={onBackend}/>
        :<p className="guest-progress" role="status">Loading stays…</p>}
    </div>
    <div hidden={view!=='profile'} className="guest-column">
      <Accounts account={account} username={username} hosted={hosted} loading={accountLoading} issue={accountIssue}
        onRefresh={refreshAccount} onSave={saveAccount}/>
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
