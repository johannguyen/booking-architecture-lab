import { useState } from 'react';
import { type Account, messageOf, request } from '../lib/api';

type Props = { account: Account | null; loading: boolean; hosted: boolean; issue: string; username: string; onSave: (account: Account) => void; onRefresh: () => void };
export function Accounts({ account, loading, hosted, issue, username, onSave, onRefresh }: Props) {
  const [name, setName] = useState(username);
  const [pending, setPending] = useState(false);
  const [problem, setProblem] = useState('');
  return <section className="panel account-panel" aria-labelledby="accounts-title">
    <div className="panel-head"><div><h2 id="accounts-title">Profile</h2></div>
      {account?.status==='Pending'&&<span className="state pending">Setting up</span>}
    </div>
    {issue && <div><p className="error" role="alert">{issue}</p><button className="secondary small" type="button" onClick={onRefresh}>Check again</button></div>}
    {account ? <>
      <div className="account-summary"><span className="avatar" aria-hidden="true">{account.name.trim().slice(0, 2).toUpperCase()}</span>
        <div><strong>{account.name}</strong>{!hosted && account.bankAccount !== null && <p>Bank account <span className="mono">{account.bankAccount}</span></p>}</div>
      </div>
      {account.status === 'Pending' && <p className="account-count" role="status">Preparing your profile…</p>}
    </> : loading ? <p className="muted" role="status">Checking your account…</p> : !issue && <form className="stack account-form" onSubmit={async e => {
      e.preventDefault();
      if (pending) return;
      setPending(true); setProblem('');
      try {
        const { data } = await request<Account>('/api/accounts', { body: { name: name.trim() } });
        onSave(data);
      } catch (error) { setProblem(messageOf(error)); }
      finally { setPending(false); }
    }}>
      <label>Name <input required maxLength={70} value={name} onChange={e => setName(e.target.value)} autoComplete="name" /></label>
      {problem && <p className="error" role="alert">{problem}</p>}
      <button className="primary" type="submit" disabled={pending}>{pending ? 'Saving…' : hosted ? 'Create booking profile' : 'Create booking account'}</button>
    </form>}
  </section>;
}
