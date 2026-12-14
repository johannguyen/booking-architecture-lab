import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {setTimeout as sleep} from 'node:timers/promises';
import {humanToken,machineToken,inspect} from './keycloak.mjs';

// Real Keycloak and both independent lab stacks. All endpoints are fixed localhost simulators.
const booking='http://localhost:8090', bookingRust='http://localhost:8092';
const bank='http://localhost:8081', bankNet='http://localhost:8082', bankRust='http://localhost:8083';
const bankIssuer=process.env.BOOKING_TEST_BANK_ISSUER ?? 'http://localhost:8191/realms/banking-lab';
const bookingUser=await humanToken('guest-one',process.env.BOOKING_GUEST_ONE_PASSWORD);
const payer=await humanToken('bank-demo',process.env.BANK_DEMO_PASSWORD,{issuer:bankIssuer,clientId:'bank-web',redirectUri:bank+'/'});
const merchant=await machineToken('booking-checkout',process.env.BANK_MERCHANT_CLIENT_SECRET ?? process.env.BOOKING_CHECKOUT_SECRET,bankIssuer);
assert.notEqual(inspect(bookingUser).iss,inspect(payer).iss);
assert(!inspect(merchant).resource_access['bank-api'].roles.includes('transfers:create'));
const send=async (base,path,token,body,key)=>{
 const headers={};
 if(token)headers.Authorization='Bearer '+token;
 if(body!==undefined)headers['Content-Type']='application/json';
 if(key)headers['Idempotency-Key']=key;
 const r=await fetch(base+path,{method:body===undefined?'GET':'POST',headers,body:body===undefined?undefined:JSON.stringify(body),signal:AbortSignal.timeout(15000)});
 return {status:r.status,data:r.headers.get('content-type')?.includes('json')?await r.json():await r.text()};
};
const good=r=>{assert(r.status>=200&&r.status<300,JSON.stringify(r));return r.data;};
async function until(get,ok){
 for(let left=90;left>0;left--){
  const x=await get();
  if(ok(x))return x;
  await sleep(900);
 }
 throw Error('Timed out waiting for expected settlement.');
}
const profile=good(await send(booking,'/api/accounts',bookingUser,{name:'Merchant-only profile'}));
assert.equal(profile.status,'Ready');
assert.equal(profile.bankAccount,null);
assert.equal((await send(booking,'/api/accounts',payer)).status,401);
const catalog=good(await send(bookingRust,'/api/catalog',bookingUser));
const roomId=catalog.rooms[0].id;
const nights=offset=>({
 roomId,guests:1,checkIn:new Date(Date.now()+offset*86400000).toISOString().slice(0,10),
 checkOut:new Date(Date.now()+(offset+1)*86400000).toISOString().slice(0,10),
});
const current=id=>send(bookingRust,'/api/reservations',bookingUser).then(good).then(x=>x.reservations.find(r=>r.id===id));
async function start(offset){
 const quote=good(await send(booking,'/api/quotes',bookingUser,nights(offset)));
 const key=randomUUID();
 const session=good(await send(booking,'/api/reservations',bookingUser,{quoteId:quote.id,paymentMode:'bundled'},key));
 const replay=good(await send(bookingRust,'/api/reservations',bookingUser,{quoteId:quote.id},key));
 assert.equal(replay.id,session.id);
 const pending=await until(()=>current(session.id),x=>x?.bankIntentId&&x.paymentState==='AwaitingApproval');
 assert.equal(pending.paymentMode,'hosted');
 assert.notEqual(pending.status,'Confirmed');
 return {quote,pending,path:'/api/payment-intents/'+pending.bankIntentId};
}
const {quote,pending,path}=await start(31);
assert.equal((await send(bank,path,bookingUser)).status,401);
const intent=good(await send(bank,path,payer));
assert.equal(intent.amount,quote.amount);
assert.equal(intent.currency,quote.currency);
assert(intent.payee,'The bank must show a payee before consent.');
assert.equal(good(await send(bank,path,merchant)).status,'AwaitingApproval');
assert.equal((await send(bank,path+'/authorize',merchant,{fromAccount:100000000001})).status,403);
const accountPath='/api/accounts/100000000001';
const before=good(await send(bank,accountPath,payer)).available;
const approval=await Promise.all([bankNet,bankRust].map(base=>send(base,path+'/authorize',payer,{fromAccount:100000000001})));
assert(approval.some(x=>x.status>=200&&x.status<300),JSON.stringify(approval));
await until(()=>current(pending.id),x=>x?.status==='Confirmed'&&x.emailState==='Delivered');
assert.equal(good(await send(bank,accountPath,payer)).available,before-quote.amount,'Only one debit across both APIs');
const another=await start(33);
good(await send(bank,another.path+'/decline',payer,{}));
await until(()=>current(another.pending.id),x=>x?.status==='Declined');
assert.equal(good(await send(bank,accountPath,payer)).available,before-quote.amount,'Decline must not debit');
assert.equal((await send(booking,'/api/quotes',bookingUser,nights(33))).status,200,'Decline must release the room hold');
console.log('PASS: separate issuers and guest/payer identity, no merchant approval, exact amount, one debit, settlement, decline and release.');
