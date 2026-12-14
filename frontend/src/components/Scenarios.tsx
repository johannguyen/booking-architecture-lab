import { useState } from 'react';
import { messageOf, request } from '../lib/api';

const scenarios = [
  ['overlapping', 'Overlapping dates', 'Two guests race for the same room and nights.'],
  ['expired', 'Expired quote', 'A guest tries to reserve after their quote expired.'],
  ['payment-timeout', 'Payment timeout', 'The booking must distinguish a timeout from a failed charge.'],
  ['worker-crash', 'Worker crash', 'A worker stops after handing off payment.'],
  ['duplicate-events', 'Duplicate events', 'The same notification arrives more than once.'],
  ['email-retry', 'Email retry', 'Delivery fails after the booking was confirmed.'],
  ['stale-price', 'Stale price', 'A quote arrives after the nightly price changed.'],
  ['price-conflict', 'Price edit conflict', 'Two editors submit changes using the same version.'],
  ['channel-conflict', 'Channel conflict', 'Another channel tries to book the same inventory.'],
  ['message-retry', 'Message retry', 'A client retries a message whose response was lost.'],
  ['payout-timeout', 'Payout timeout', 'A host payout has an unknown outcome.'],
  ['refund-after-payout', 'Refund after payout', 'A guest refund occurs after the host was paid.'],
  ['rating-replay', 'Review replay', 'A client sends the same review again.'],
  ['regional-outage', 'Regional outage', 'The primary region is unavailable during a request.'],
  ['cache-surge', 'Cache surge', 'Many visitors search for popular dates at once.'],
] as const;
type ScenarioResult = { scenario: string; result: unknown; trace?: { ord: number; step: string }[] };

export function Scenarios({ onBackend }: { onBackend: (value: string | null) => void }) {
  const [picked, setPicked] = useState<string>(scenarios[0][0]);
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<ScenarioResult | null>(null);
  const [problem, setProblem] = useState('');
  return <section className="panel scenarios-panel" aria-labelledby="scenario-title">
    <div className="panel-head"><div><p className="eyebrow">Fault injection</p><h2 id="scenario-title">Failure scenarios</h2></div><span className="subtle-chip">Test mode</span></div>
    <form className="stack" onSubmit={async e => {
      e.preventDefault();
      if (running) return;
      setRunning(true); setProblem(''); setResult(null);
      try {
        const { data, backend } = await request<ScenarioResult>('/api/scenarios', { body: { scenario: picked } });
        onBackend(backend); setResult(data);
      } catch (error) { setProblem(messageOf(error)); }
      finally { setRunning(false); }
    }}>
      <label>Scenario <select aria-label="Scenario" value={picked} disabled={running} onChange={e => { setPicked(e.target.value); setResult(null); setProblem(''); }}>
        {scenarios.map(([key, title]) => <option key={key} value={key}>{title}</option>)}
      </select></label>
      <p className="muted">{scenarios.find(s => s[0] === picked)?.[2]}</p>
      <button className="primary" type="submit" disabled={running}>{running ? 'Running…' : 'Run scenario'}</button>
    </form>
    {problem && <p className="error" role="alert">{problem}</p>}
    {result && <div className="scenario-result" aria-live="polite">
      <h3>{scenarios.find(s => s[0] === result.scenario)?.[1] ?? result.scenario}</h3>
      {result.trace?.length ? <ol>{result.trace.map(item => <li key={item.ord}>{item.step}</li>)}</ol> : null}
      {typeof result.result === 'string' ? <p>{result.result}</p> : <pre>{JSON.stringify(result.result, null, 2)}</pre>}
    </div>}
  </section>;
}
