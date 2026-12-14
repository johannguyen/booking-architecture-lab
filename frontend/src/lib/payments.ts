export type PaymentSettings =
  | { paymentMode: 'bundled' }
  | { paymentMode: 'hosted'; bankApprovalOrigin: string; paymentsConfigured: boolean };

export const bundledPayments: PaymentSettings = { paymentMode: 'bundled' };
const localBank = 'http://localhost:8081';
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;

export function paymentSettings(mode: unknown, configuredOrigin: unknown, configured?: unknown): PaymentSettings {
  if (mode === undefined || mode === 'bundled') return bundledPayments;
  if (mode !== 'hosted') throw new Error('The payment mode configuration is invalid.');
  const raw = configuredOrigin === undefined ? localBank : configuredOrigin;
  if (typeof raw !== 'string') throw new Error('The bank approval origin is invalid.');
  const url = new URL(raw);
  const localHttp = url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (!(url.protocol === 'https:' || localHttp) || url.username || url.password || url.search || url.hash || url.pathname !== '/') {
    throw new Error('Configure an HTTPS bank approval origin, or a local HTTP origin for development.');
  }
  if (configured !== undefined && typeof configured !== 'boolean') throw new Error('The payment availability configuration is invalid.');
  // Older config files did not have this flag; the backend always enforces the real gate.
  return { paymentMode: 'hosted', bankApprovalOrigin: url.origin, paymentsConfigured: configured ?? true };
}

export function approvalUrl(settings: PaymentSettings, reservation: {
  paymentMode?: string; bankIntentId?: string | null; paymentState: string; status: string;
}): string | null {
  if (settings.paymentMode !== 'hosted' || !settings.paymentsConfigured || reservation.paymentMode?.toLowerCase() === 'bundled'
    || !/^(?:awaitingapproval|pending)$/i.test(reservation.paymentState)
    || /cancel|expire|refund|fail|declin|reject|confirm/i.test(reservation.status)
    || typeof reservation.bankIntentId !== 'string' || !uuid.test(reservation.bankIntentId)
    || reservation.bankIntentId === '00000000-0000-0000-0000-000000000000') return null;
  const url = new URL('/approve-payment', settings.bankApprovalOrigin);
  url.searchParams.set('id', reservation.bankIntentId);
  return url.href;
}
