import assert from 'node:assert/strict';
import { humanToken, issuer, machineToken, inspect } from './keycloak.mjs';
import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';

const auto = process.env.BOOKING_AUTO || 'http://127.0.0.1:8090';
const dotnet = process.env.BOOKING_DOTNET || 'http://127.0.0.1:8091';
const rust = process.env.BOOKING_RUST || 'http://127.0.0.1:8092';
async function until(fn, deadline=120_000) {
  const end=Date.now()+deadline; let error;
  while(Date.now()<end) {
    try { if(await fn()) return; } catch (e) { error=e; }
    await sleep(900);
  }
  throw error || new Error('Timed out waiting for expected state.');
}
async function call(host, path, body, token, key) {
  const headers={};
  if(body!==undefined) headers['Content-Type']='application/json';
  if(token) headers.Authorization='Bearer '+token;
  if(key) headers['Idempotency-Key']=key;
  const response=await fetch(host+path,{method:body===undefined?'GET':'POST',headers,body:body===undefined?undefined:JSON.stringify(body),signal:AbortSignal.timeout(22000)});
  const type=response.headers.get('content-type');
  const data=type?.includes('json')?await response.json():await response.text();
  return {status:response.status,data,backend:response.headers.get('x-booking-backend')};
}
function ok(r,status=200) { assert.equal(r.status,status,JSON.stringify(r.data)); return r.data; }
const mode=process.argv[2];
await until(async()=> (await fetch(issuer+'/.well-known/openid-configuration')).ok,180000);
const guestOne = await humanToken('guest-one',process.env.BOOKING_GUEST_ONE_PASSWORD);
const guestTwo = await humanToken('guest-two',process.env.BOOKING_GUEST_TWO_PASSWORD);
const operator = await humanToken('operator',process.env.BOOKING_OPERATOR_PASSWORD);
if(mode==='rust-only'||mode==='dotnet-only') {
  const expected=mode.split('-')[0];
  await until(async()=> {
    const r=await call(auto,'/api/catalog',undefined,guestOne);
    return r.status===200 && r.backend===expected;
  });
  const result=await call(auto,'/api/search',{cityId:1,guests:2, checkIn:'2035-01-03',checkOut:'2035-01-04'},guestOne);
  assert.equal(result.backend,expected,`Failover search returned HTTP ${result.status}: ${String(typeof result.data==='string' ? result.data : JSON.stringify(result.data)).slice(0,250)}`);
  assert(result.status===200||result.status===400);
  console.log('Automatic frontend remains usable via '+expected);
  process.exit();
}
for(const [host,engine] of [[dotnet,'dotnet'],[rust,'rust']]) {
  await until(async()=> (await call(host,'/api/health')).status===200);
  assert.equal((await call(host,'/api/catalog',undefined,guestOne)).backend,engine);
}
const mainPage=await fetch(auto);
assert.equal(mainPage.status,200);
assert.match(await mainPage.text(),/<div id="root">/);
const seen=new Set(await Promise.all(Array.from({length:12},async()=> (await call(auto,'/api/catalog',undefined,guestOne)).backend)));
assert(seen.has('rust')&&seen.has('dotnet'),'both backends must serve auto mode');
const catalog=ok(await call(dotnet,'/api/catalog',undefined,guestOne));
assert(catalog.countries.length>=2&&catalog.cities.length>=3&&catalog.rooms.length>=4);
assert.deepEqual(ok(await call(rust,'/api/catalog',undefined,guestOne)),catalog);
for (const host of [dotnet,rust]) {
  assert.equal((await call(host,'/api/catalog')).status,401);
  assert.equal((await call(host,'/api/catalog',undefined,'bad.token.here')).status,401);
  assert.equal((await call(host,'/api/channels',undefined,guestOne)).status,403);
}
const service = inspect(await machineToken('booking-worker',process.env.BOOKING_WORKER_CLIENT_SECRET));
assert.equal(service.azp,'booking-worker');
assert(service.resource_access['booking-payments-api'].roles.includes('transfers:create'));
assert(!service.resource_access['booking-payments-api'].roles.includes('accounts:write'));
assert.equal((await call(dotnet,'/api/catalog',undefined,await machineToken('booking-worker',process.env.BOOKING_WORKER_CLIENT_SECRET))).status,401);
const first=await guest('Dual backend guest 1',guestOne);
const second=await guest('Dual backend guest 2',guestTwo);
async function guest(name,token) {
  const x = await call(dotnet,'/api/accounts',{name},token);
  assert([200,202].includes(x.status),JSON.stringify(x.data));
  let account;
  await until(async()=> {
    account=ok(await call(rust,'/api/accounts',undefined,token)).accounts[0];
    return account?.status==='Ready' && Number.isSafeInteger(account.bankAccount);
  });
  return {...account,token};
}
assert.equal(ok(await call(rust,'/api/accounts',undefined,first.token)).accounts[0].id,first.id);
assert.notEqual(first.bankAccount,second.bankAccount);
const day=(n)=>new Date(Date.now()+n*86400000).toISOString().slice(0,10);
const dates={checkIn:day(15),checkOut:day(17),guests:2};
const openRooms=ok(await call(rust,'/api/search',{cityId:1,...dates},guestOne)).rooms;
assert(openRooms.length);
const roomId=openRooms[0].id;
const q1=ok(await call(dotnet,'/api/quotes',{roomId,...dates},first.token));
const q2=ok(await call(rust,'/api/quotes',{roomId,...dates},second.token));
const k1=randomUUID(),k2=randomUUID();
const racers=[
  [dotnet,first,q1,k1],[rust,second,q2,k2],
];
const result=await Promise.all(racers.map(([h,g,q,key])=>call(h,'/api/reservations',{quoteId:q.id},g.token,key)));
assert.deepEqual(result.map(r=>r.status).sort(),[202,409]);
const winnerIndex=result.findIndex(r=>r.status===202), winner=racers[winnerIndex];
const [original,guestRow,q,key]=winner; const other=original===rust?dotnet:rust;
const reservation=result[winnerIndex].data.id;
assert.equal(ok(await call(other,'/api/reservations',{quoteId:q.id},guestRow.token,key)).id,reservation);
async function booking(host,g,id) { return ok(await call(host,'/api/reservations',undefined,g.token)).reservations.find(x=>x.id===id); }
await until(async()=> {
  const found=await booking(other,guestRow,reservation);
  return found?.status==='Confirmed' && found.emailState==='Delivered' && found.paymentState==='Settled';
});
const message={reservationId:reservation,text:'A real test message'};
const msgKey=randomUUID();
const one=ok(await call(rust,'/api/messages',message,guestRow.token,msgKey));
const replay=ok(await call(dotnet,'/api/messages',message,guestRow.token,msgKey));
assert.equal(one.sequence,replay.sequence);
assert.equal((await booking(dotnet,guestRow,reservation)).messages.length,1);
const patch={roomId,date:day(18),price:13000,version:0};
assert.equal(ok(await call(rust,'/api/pricing',patch,operator)).version,1);
const conflict=await call(dotnet,'/api/pricing',{...patch,price:14000},operator);
assert.equal(conflict.status,409);
assert.equal(conflict.data.price,13000);
const channel=ok(await call(rust,'/api/channels',{roomId,reference:'external-'+randomUUID(),...dates},operator));
assert.equal(channel.state,'Conflict');
ok(await call(dotnet,'/api/cancellations',{reservationId:reservation},guestRow.token,randomUUID()));
await until(async()=> (await booking(rust,guestRow,reservation)).status==='Refunded');
const scenarios=['overlapping','expired','payment-timeout','worker-crash','duplicate-events','email-retry','stale-price','price-conflict','channel-conflict','message-retry','payout-timeout','refund-after-payout','rating-replay','regional-outage','cache-surge'];
for(const [i,scenario] of scenarios.entries()) {
  const response=await call(i%2?rust:dotnet,'/api/scenarios',{scenario},guestOne);
  assert.equal(response.status,200,scenario+': '+JSON.stringify(response.data));
  const x=response.data;
  assert.equal(x.scenario,scenario);
  assert(x.result&&x.trace.length>=2,scenario);
}
console.log('Keycloak auth, HTTP parity, cross-backend race/retry, bank payment and refund, outbox, channel conflict, pricing CAS, messaging and '+scenarios.length+' scenarios passed.');
