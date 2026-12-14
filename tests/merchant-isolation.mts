import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {setTimeout as sleep} from 'node:timers/promises';
import {humanToken, inspect, machineToken} from './keycloak.mjs';

// The same independently running Bank accepts two confidential OAuth clients.
// The Webshop client below is a synthetic API consumer, not a second Bank or UI.
const bankNet='http://localhost:8082', bankRust='http://localhost:8083';
const bankIssuer=process.env.BOOKING_TEST_BANK_ISSUER ?? 'http://localhost:8191/realms/banking-lab';
const bookingSecret=process.env.BANK_MERCHANT_CLIENT_SECRET;
const shopSecret=process.env.WEBSHOP_CHECKOUT_SECRET;
assert(bookingSecret && shopSecret && bookingSecret !== shopSecret);
const guestPassword=process.env.LAB_DEMO_PASSWORD;
const bankPassword=process.env.BANK_TEST_DEMO_PASSWORD;
assert(guestPassword && bankPassword && guestPassword !== bankPassword);
const [booking, shop, payer, guest] = await Promise.all([
  machineToken('booking-checkout',bookingSecret,bankIssuer),
  machineToken('webshop-checkout',shopSecret,bankIssuer),
  humanToken('user1',bankPassword,{issuer:bankIssuer,clientId:'bank-web',redirectUri:'http://localhost:8081/'}),
  humanToken('user1',guestPassword),
]);
assert.notEqual(inspect(guest).iss,inspect(payer).iss);
assert.notEqual(inspect(guest).sub,inspect(payer).sub);

type Intent = {id:string; amount:number; currency:string; bookingReference:string; payee:string; returnUrl:string; status:string; transferId?:string};
type Transfer = {id:string; toAccount:number};
type Result<T> = {status:number; data:T};
async function call<T>(origin:string,path:string,token:string,body?:object,key?:string):Promise<Result<T>>{
  const result=await fetch(origin+path,{
    method:body===undefined?'GET':'POST',
    headers:{Authorization:'Bearer '+token,...(body===undefined?{}:{'Content-Type':'application/json'}),...(key?{'Idempotency-Key':key}:{})},
    body:body===undefined?undefined:JSON.stringify(body),
    signal:AbortSignal.timeout(10_000),
    redirect:'error',
  });
  const raw=await result.text();
  let data=raw as T;
  if(raw && result.headers.get('content-type')?.includes('json')) data=JSON.parse(raw);
  return {status:result.status,data};
}
function allowed<T>(result: Result<T>): T {
  assert(result.status>=200 && result.status<300,JSON.stringify(result));
  return result.data;
}
function denied(result: Result<unknown>) {
  assert([400,401,403,404,409,422].includes(result.status),JSON.stringify(result));
}
async function settled(path:string,token:string){
  for(let i=0;i<80;i++) {
    const current=allowed(await call<Intent>(bankRust,path,token));
    if(current.status==='Settled') return current;
    assert(!['Rejected','Returned','Expired'].includes(current.status),JSON.stringify(current));
    await sleep(500);
  }
  throw Error('Timed out waiting for '+path);
}

const root='/api/payment-intents';
const merchant1Return='http://localhost:8090/payment-return';
const merchant2Return='http://localhost:8095/payment-return';
const amount=150, ref=randomUUID(), sharedKey=randomUUID(), input={amount,currency:'EUR',bookingReference:ref};
denied(await call(bankNet,root,booking,{...input,returnUrl:'https://not-registered.invalid/payment-return'},randomUUID()));
denied(await call(bankRust,root,shop,{...input,returnUrl:merchant1Return},randomUUID()));
assert.equal((await call(bankNet,root,guest,input,randomUUID())).status,401,'Booking end-user token must not be a Bank credential.');
const booked=allowed(await call<Intent>(bankNet,root,booking,{...input,returnUrl:merchant1Return},sharedKey));
const bought=allowed(await call<Intent>(bankRust,root,shop,{...input,returnUrl:merchant2Return},sharedKey));
assert.notEqual(booked.id,bought.id,'Idempotency keys are merchant-scoped.'); 
assert.equal(booked.returnUrl,merchant1Return);
assert.equal(bought.returnUrl,merchant2Return);
assert.notEqual(booked.payee,bought.payee);
assert.equal(booked.bookingReference.toLowerCase(),ref);
assert.equal(bought.bookingReference.toLowerCase(),ref);
assert.equal(allowed(await call<Intent>(bankRust,root,booking,{...input,returnUrl:merchant1Return},sharedKey)).id,booked.id);
assert.equal(allowed(await call<Intent>(bankNet,root,shop,{...input,returnUrl:merchant2Return},sharedKey)).id,bought.id);
const p1=root+'/'+booked.id,p2=root+'/'+bought.id;
denied(await call(bankRust,p1,shop));
denied(await call(bankNet,p2,booking));
assert.equal((await call(bankNet,p1+'/authorize',booking,{fromAccount:299999999771,pin:'1111'})).status,403);
assert.equal((await call(bankRust,p2+'/authorize',shop,{fromAccount:299999999771,pin:'1111'})).status,403);

for(const [origin,path] of [[bankNet,p1],[bankRust,p2]]){
  allowed(await call(origin,path+'/authorize',payer,{fromAccount:299999999771,pin:'1111'}));
}
const [bookingPaid,shopPaid]=await Promise.all([settled(p1,booking),settled(p2,shop)]);
assert(bookingPaid.transferId && shopPaid.transferId);
const [bookingTransfer,shopTransfer]=await Promise.all([
  call<Transfer>(bankNet,'/api/transfers/'+bookingPaid.transferId,payer).then(allowed),
  call<Transfer>(bankRust,'/api/transfers/'+shopPaid.transferId,payer).then(allowed),
]);
assert.equal(bookingTransfer.toAccount,299999999988);
assert.equal(shopTransfer.toAccount,299999999989);
denied(await call(bankRust,p1+'/refund',shop,{},randomUUID()));
denied(await call(bankNet,p2+'/refund',booking,{},randomUUID()));
assert.equal((await call(bankRust,p2+'/payout',shop,{hostAccount:299999999781},randomUUID())).status,403);
const refund = allowed(await call<{id:string}>(bankNet,p2+'/refund',shop,{},randomUUID()));
assert(refund.id);
denied(await call(bankRust,p2+'/disposition',booking));
console.log('PASS: independent OAuth issuers, merchant-owned destination and exact return, scoped idempotency, payer-only approval, separate accounts, scoped refunds and no webshop payouts.');
