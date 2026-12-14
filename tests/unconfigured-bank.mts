import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {humanToken} from './keycloak.mjs';
const token=await humanToken('user1',process.env.LAB_DEMO_PASSWORD);
const origins=['http://localhost:8091','http://localhost:8092'];
const api=async (origin:string,path:string,body?:object,key?:string)=>fetch(origin+path,{
  method:body===undefined?'GET':'POST',
  headers:{Authorization:'Bearer '+token,...(body===undefined?{}:{'content-type':'application/json'}),...(key?{'Idempotency-Key':key}:{})},
  body:body===undefined?undefined:JSON.stringify(body),
  signal:AbortSignal.timeout(10_000),
});
const day=(offset:number)=>new Date(Date.now()+offset*86_400_000).toISOString().slice(0,10);
const account=await api(origins[0],'/api/accounts',{name:'User 1'});
assert(account.ok);
for(const origin of origins){
  const catalog=await api(origin,'/api/catalog');
  assert.equal(catalog.status,200);
  const {rooms}=await catalog.json();
  assert(rooms.length>0);
  const stay={roomId:rooms[0].id,checkIn:day(121),checkOut:day(122),guests:1};
  const quote=await api(origin,'/api/quotes',stay);
  assert.equal(quote.status,200);
  const {id}=await quote.json();
  const booking=await api(origin,'/api/reservations',{quoteId:id},randomUUID());
  assert.equal(booking.status,503,await (booking.clone()).text());
  const error=await booking.json();
  assert.equal(error.code,'PAYMENTS_NOT_CONFIGURED');
  assert.equal((await api(origin,'/api/quotes',stay)).status,200,'An unconfigured checkout must not hold inventory.');
}
console.log('PASS: independent Booking starts and serves inventory with no Bank running or credentials configured; both backends reject checkout without a hold.');
