import { accessToken } from './auth';

export type Country = { code: string; name: string };
export type City = { id: number; countryCode: string; name: string; latitude?: number | null; longitude?: number | null };
export type Room = { propertyType?: 'hotel' | 'apartment'; id: number; cityId: number; name: string; price: number; currency: string; capacity: number; hostUsername?: string; amount?: number; rating?: number | null; reviewCount?: number; distanceKm?: number | null };
export type Catalog = { countries: Country[]; cities: City[]; rooms: Room[] };
export type Account = { id: string; name: string; bankAccount: string | number | null; status: 'Pending' | 'Ready' };
export const accountReady = (account: Account | null): boolean => account?.status === 'Ready';
export type Reservation = {
  id: string; roomId: number; roomName?: string; checkIn: string; checkOut: string; status: string;
  amount: number; currency: string; paymentState: string; emailState: string;
  paymentMode?: 'hosted' | 'bundled'; bankIntentId?: string | null;
  refundState?: string | null;
  payoutState?: string | null;
  payoutEligibleAt?: string | null;
  messages?: { sequence: number; text: string; createdAt: string }[];
};
export type Stay = { checkIn: string; checkOut: string; guests: number };
export type Quote = { id: string; amount: number; currency: string; expiresAt: string };
type RequestOptions = { body?: object; key?: string; signal?: AbortSignal };

export class HttpError extends Error {
  constructor(public readonly status: number, message: string, public readonly details: Record<string, unknown> = {}) { super(message); }
}
export async function request<T>(path: string, options: RequestOptions = {}) {
  const { body, key, signal } = options;
  if (!path.startsWith('/api/')) throw new Error('Booking requests must use the same-origin API.');
  const token = await accessToken();
  const response = await fetch(path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: {
      Accept: 'application/json',
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      Authorization: `Bearer ${token}`,
      ...(key ? { 'Idempotency-Key': key } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body), signal, cache: 'no-store', redirect: 'error',
  });
  const result: unknown = await response.json().catch(() => undefined);
  const fields = result && typeof result === 'object' ? result as Record<string, unknown> : {};
  if (!response.ok) {
    const message = [fields.error, fields.detail, fields.message, fields.title].find(v => typeof v === 'string');
    throw new HttpError(response.status, typeof message === 'string' ? message : `Request failed (${response.status}).`, fields);
  }
  if (result === undefined) throw new Error('The service did not return JSON.');
  return { data: result as T, backend: response.headers.get('X-Booking-Backend') };
}

export function messageOf(error: unknown) {
  return error instanceof Error ? error.message : 'Something went wrong.';
}
export function money(amount: number, currency: string) {
  try { return new Intl.NumberFormat(undefined, { style: 'currency', currency }).format(amount / 100); }
  catch { return `${(amount / 100).toFixed(2)} ${currency}`; }
}
export function localDate(offset = 0) {
  const date = new Date();
  date.setDate(date.getDate() + offset);
  return [date.getFullYear(), String(date.getMonth() + 1).padStart(2, '0'), String(date.getDate()).padStart(2, '0')].join('-');
}

export function requestKey() {
  // randomUUID is secure-context only; the LAN demo may be served over plain HTTP.
  if (globalThis.crypto.randomUUID) return globalThis.crypto.randomUUID();
  const b = globalThis.crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 15) | 64;
  b[8] = (b[8] & 63) | 128;
  const s = Array.from(b, n => n.toString(16).padStart(2, '0')).join('');
  return `${s.slice(0, 8)}-${s.slice(8, 12)}-${s.slice(12, 16)}-${s.slice(16, 20)}-${s.slice(20)}`;
}
