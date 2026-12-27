import { useCallback, useEffect, useState } from 'react';
import { type Account, type Catalog, accountReady, messageOf, request } from '../lib/api';
import { type PaymentSettings } from '../lib/payments';

export function useWorkspace(payments: PaymentSettings, onBackend: (value: string | null) => void) {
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
  const retryCatalog = useCallback(() => setReload(x => x + 1), []);
  const saveAccount = useCallback((next: Account) => { setAccount(next); refreshAccount(); }, [refreshAccount]);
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

  return { catalog, account, catalogIssue, accountIssue, accountLoading, revision, refresh, refreshAccount, retryCatalog, saveAccount, ready, hosted, paymentsConfigured };
}
