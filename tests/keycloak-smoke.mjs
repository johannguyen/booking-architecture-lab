import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import {humanToken,machineToken,inspect,issuer} from './keycloak.mjs';
let ready=false;
for (let i=0;i<80;i++){
 try { ready=(await fetch(issuer+'/.well-known/openid-configuration',{signal:AbortSignal.timeout(2000)})).ok; }catch{}
 if(ready)break;
 await sleep(1000);
}
assert(ready,'Keycloak never became ready');
for (const [user,key,operator] of [['guest-one','BOOKING_GUEST_ONE_PASSWORD',false],['guest-two','BOOKING_GUEST_TWO_PASSWORD',false],['operator','BOOKING_OPERATOR_PASSWORD',true]]) {
 const jwt=inspect(await humanToken(user,process.env[key]));
 assert.equal(jwt.azp,'booking-web'); assert(jwt.aud.includes('booking-api'));
 assert(jwt.resource_access['booking-api'].roles.includes('customer'));
 assert.equal(jwt.resource_access['booking-api'].roles.includes('operator'),operator);
 assert(!jwt.resource_access['booking-payments-api']);
 console.log(user+': real Keycloak authorization code + PKCE and roles OK');
}
for (const [id,key,roles] of [['booking-worker','BOOKING_WORKER_CLIENT_SECRET',['transfers:create','transfers:read','transfers:return']],['booking-provisioner','BOOKING_PROVISION_CLIENT_SECRET',['accounts:write']]]) {
 const jwt=inspect(await machineToken(id,process.env[key]));
 assert.equal(jwt.azp,id); assert(jwt.aud.includes('booking-payments-api')); assert(!jwt.resource_access['booking-api']);
 assert.deepEqual(jwt.resource_access['booking-payments-api'].roles.sort(),roles.sort());
 console.log(id+': real Keycloak client credentials and isolated roles OK');
}
