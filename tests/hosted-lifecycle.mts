import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomInt, randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { humanToken, inspect, machineToken } from './keycloak.mjs';

const booking = 'http://localhost:8090', bookingNet = 'http://localhost:8091', bookingRust = 'http://localhost:8092';
const bank = 'http://localhost:8081', bankNet = 'http://localhost:8082', bankRust = 'http://localhost:8083';
const bankIssuer = process.env.BOOKING_TEST_BANK_ISSUER ?? 'http://localhost:8191/realms/banking-lab';
const project = process.env.BOOKING_TEST_PROJECT ?? 'booking-architecture-lab';
const password = process.env.LAB_DEMO_PASSWORD;
const bankPassword = process.env.BANK_TEST_DEMO_PASSWORD;
assert(password && bankPassword, 'Load Booking .env and set BANK_TEST_DEMO_PASSWORD from the separate Bank sandbox.');
assert.equal(process.env.BOOKING_TEST_ADVANCE_LOCAL_DB, '1', 'Run only on a disposable local lab: this test changes one checkout timestamp.');
assert(/^[a-z0-9][a-z0-9_-]*$/.test(project));

type Result<T> = { status: number; body: T };
type Quote = { id: string; amount: number; currency: string };
type Reservation = { id: string; status: string; paymentState: string; bankIntentId: string; refundState?: string; payoutState?: string; payoutEligibleAt?: string };
type Room = { id: number; cityId: number; price: number; currency: string; hostName?: string; hostUsername?: string };
type Catalog = { countries: {code: string}[]; cities: {id: number}[]; rooms: Room[] };
function ok<T>(r: Result<T>): T {
  assert(r.status >= 200 && r.status < 300, JSON.stringify(r));
  return r.body;
}
async function request<T>(base: string, path: string, token: string, payload?: object, key?: string): Promise<Result<T>> {
  const res = await fetch(base + path, {
    method: payload === undefined ? 'GET' : 'POST',
    headers: { Authorization: 'Bearer ' + token, ...(payload === undefined ? {} : {'Content-Type': 'application/json'}),
      ...(key ? {'Idempotency-Key': key} : {}) },
    body: payload === undefined ? undefined : JSON.stringify(payload),
    signal: AbortSignal.timeout(15_000),
  });
  const body: T = res.headers.get('content-type')?.includes('json') ? await res.json() : await res.text() as T;
  return {status: res.status, body};
}
async function until<T>(read: () => Promise<T>, check: (res: T) => boolean, label: string) {
  let last: T | undefined;
  for (let i = 0; i < 105; i++) {
    last = await read();
    if (check(last)) return last;
    await sleep(900);
  }
  throw Error(label + ': timed out. Last value: ' + JSON.stringify(last));
}

const users = ['user1', 'user2', 'user3', 'host1', 'host2', 'host3'] as const;
const bankOptions = { issuer: bankIssuer, clientId: 'bank-web', redirectUri: bank + '/' };
const bookingTokens = await Promise.all(users.map(user => humanToken(user, password)));
const bankTokens = await Promise.all([...users, 'bookingapp'].map(user => humanToken(user, bankPassword, bankOptions)));
assert.equal(new Set(bookingTokens.map(t => inspect(t).sub)).size, 6);
assert.equal(new Set(bankTokens.map(t => inspect(t).sub)).size, 7);
assert.notEqual(inspect(bookingTokens[0]).sub, inspect(bankTokens[0]).sub);
const [guest] = bookingTokens, [payer, wrongPayer] = bankTokens;
const checkout = await machineToken('booking-checkout', process.env.BANK_MERCHANT_CLIENT_SECRET ?? process.env.BOOKING_CHECKOUT_SECRET, bankIssuer);

const numbers = [299999999771, 299999999772, 299999999773, 299999999781, 299999999782, 299999999783, 299999999988];
const balances = () => Promise.all(bankTokens.map((token, i) => request<{available:number}>(bank, '/api/accounts/' + numbers[i], token).then(ok).then(x => x.available)));
const initial = await balances();
assert(initial.every(n => Number.isSafeInteger(n) && n >= 0));
if (process.env.BOOKING_TEST_FRESH_DB === '1') {
  assert.deepEqual(initial, [1_000_000, 1_000_000, 1_000_000, 1_000_000, 1_000_000, 1_000_000, 100_000_000]);
}
const netCatalog = ok(await request<Catalog>(bookingNet, '/api/catalog', guest));
const rustCatalog = ok(await request<Catalog>(bookingRust, '/api/catalog', guest));
assert.deepEqual(rustCatalog, netCatalog, 'Both API implementations read the same seeded catalog.');
assert(netCatalog.countries.length >= 15 && netCatalog.cities.length >= 20 && netCatalog.rooms.length >= 60);
assert(netCatalog.rooms.every(r => r.price > 0));
const room = netCatalog.rooms.find(r => (r.hostUsername ?? r.hostName)?.toLowerCase() === 'host1');
assert(room, 'Expected a seeded rental assigned to host1.');
assert.deepEqual(new Set(netCatalog.rooms.flatMap(r => (r.hostUsername ?? r.hostName) ? [(r.hostUsername ?? r.hostName)!.toLowerCase()] : [])),
  new Set(['host1', 'host2', 'host3']));
ok(await request(booking, '/api/accounts', guest, {name: 'User 1'}));
ok(await request(booking, '/api/accounts', bookingTokens[1], {name: 'User 2'}));

const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
const startOffset = randomInt(40, 100);
const get = (id: string, base = bookingRust) => request<{reservations:Reservation[]}>(base, '/api/reservations', guest).then(ok).then(x => x.reservations.find(r => r.id === id));
async function start(offset: number) {
  const checkOut = day(offset+1);
  const quote = ok(await request<Quote>(bookingNet, '/api/quotes', guest, {
    roomId: room!.id, guests: 1, checkIn: day(offset), checkOut,
  }));
  const key = randomUUID();
  const {id} = ok(await request<{id:string}>(bookingNet, '/api/reservations', guest, {quoteId:quote.id},key));
  assert.equal(ok(await request<{id:string}>(bookingRust, '/api/reservations', guest, {quoteId:quote.id},key)).id,id);
  const pending = await until(() => get(id), r => !!r?.bankIntentId && r.paymentState === 'AwaitingApproval', 'Bank approval');
  return { id, quote, checkOut, path:'/api/payment-intents/' + pending!.bankIntentId };
}

const refund = await start(startOffset);
assert.equal((await request(bankRust, refund.path + '/authorize', checkout, {fromAccount:numbers[0],pin:'1111'})).status,403);
assert((await request(bankNet, refund.path + '/authorize', wrongPayer, {fromAccount:numbers[0],pin:'1111'})).status >= 400);
assert.equal((await request(bankRust, refund.path + '/authorize', payer, {fromAccount:numbers[0],pin:'0123'})).status,403);
assert.deepEqual(await balances(),initial,'Rejected approval must not move any funds.');
const approve = async (target: typeof refund) => {
  const replies = await Promise.all([bankNet, bankRust].map(base =>
    request(base, target.path + '/authorize', payer, {fromAccount:numbers[0],pin:'1111'})));
  assert(replies.some(reply => reply.status >= 200 && reply.status < 300), JSON.stringify(replies));
  return (await until(() => get(target.id), r => r?.status === 'Confirmed', 'Booking confirmation'))!;
};
await approve(refund);
const collected = await balances();
assert.equal(collected[0],initial[0]-refund.quote.amount);
assert.equal(collected[6],initial[6]+refund.quote.amount);
assert.deepEqual(collected.slice(3,6),initial.slice(3,6),'A settled stay must not pay the host early.');
const lost = await request(bookingNet, '/api/cancellations', bookingTokens[1], {reservationId:refund.id},randomUUID());
assert.equal(lost.status,404, 'A guest cannot cancel another guest’s reservation.');
const cancelKey = randomUUID();
ok(await request(bookingNet, '/api/cancellations', guest, {reservationId:refund.id},cancelKey));
ok(await request(bookingRust, '/api/cancellations', guest, {reservationId:refund.id},cancelKey));
await until(() => get(refund.id), r => r?.status === 'Refunded' && r.refundState === 'Settled', 'Refund');
assert.deepEqual(await balances(), initial, 'A full refund restores both original balances exactly once.');

const payout = await start(startOffset + 2);
const confirmed = await approve(payout);
assert.equal(Date.parse(confirmed.payoutEligibleAt ?? ''),Date.parse(payout.checkOut+'T11:05:00Z'));
assert.equal(confirmed.payoutState,'Scheduled');
assert.equal((await balances())[3],initial[3]);

function simulateCheckout(minutesAgo: 4 | 6) {
  assert(/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(payout.id));
  const query = `SET NOCOUNT ON;
  SET ANSI_NULLS ON; SET ANSI_PADDING ON; SET ANSI_WARNINGS ON; SET ARITHABORT ON;
  SET CONCAT_NULL_YIELDS_NULL ON; SET QUOTED_IDENTIFIER ON; SET NUMERIC_ROUNDABORT OFF;
  UPDATE booking.Reservation
  SET CheckoutAt=DATEADD(minute,-${minutesAgo},SYSUTCDATETIME())
  WHERE Id='${payout.id}' AND Status='Confirmed' AND PaymentMode='hosted';
  IF @@ROWCOUNT <> 1 THROW 51000, 'Expected one test reservation', 1;`;
  execFileSync('docker', ['compose','-p',project,'-f','compose.yaml','exec','-T','sql',
    'sh','-c','exec /opt/mssql-tools18/bin/sqlcmd -S localhost -U sa -P "$MSSQL_SA_PASSWORD" -C -b -I -d BookingLab -Q "$1"','lab',query],
  {stdio:'inherit',timeout:15000});
}
simulateCheckout(4);
await sleep(2_500);
assert.equal((await get(payout.id))?.payoutState,'Scheduled','Payout must remain scheduled before five minutes.');
assert.equal((await balances())[3],initial[3]);
simulateCheckout(6);
await until(() => get(payout.id), r => r?.payoutState === 'Settled', 'Five-minute payout');
const afterPayout = await balances();
assert.deepEqual(afterPayout,[initial[0]-payout.quote.amount,initial[1],initial[2],initial[3]+payout.quote.amount,
  initial[4],initial[5],initial[6]], 'Only the assigned host receives one payout.');
assert.equal((await request(bookingRust, '/api/cancellations', guest, {reservationId:payout.id},randomUUID())).status,409);
assert((await request(bankNet, payout.path+'/refund', checkout, {},randomUUID())).status >= 400, 'Bank rejects a refund after payout.');
assert.deepEqual(await balances(),afterPayout);
console.log('PASS: seeded users, rental catalog parity, ownership, approval PIN, merchant credit, full refund, five-minute payout, single execution.');
