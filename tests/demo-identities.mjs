import assert from 'node:assert/strict';
import { humanToken, inspect, issuer } from './keycloak.mjs';

const password = process.env.LAB_DEMO_PASSWORD;
assert(password, 'Set LAB_DEMO_PASSWORD from the ignored local .env.');
const bankIssuer = process.env.BOOKING_TEST_BANK_ISSUER ?? 'http://localhost:8191/realms/banking-lab';
const bankPassword=process.env.BANK_TEST_DEMO_PASSWORD;
assert(bankPassword,'Set BANK_TEST_DEMO_PASSWORD from Bank Lab.');
const bankRedirect = process.env.BOOKING_TEST_BANK_REDIRECT ?? 'http://localhost:8081/';

for (const [realm, base, resource, clientId, redirectUri] of [
  ['architecture-labs', issuer, 'booking-api', 'booking-web', undefined],
  ['banking-lab', bankIssuer, 'bank-api', 'bank-web', bankRedirect],
]) {
  const bank=realm==='banking-lab';
  const suffix=i=>'00000000000'+i;
  const identities=[1,2,3].flatMap(i=>[
    ['user'+i,(bank?'31000000':'41000000')+'-0000-4000-8000-'+suffix(i),['customer']],
    ['host'+i,(bank?'32000000':'42000000')+'-0000-4000-8000-'+suffix(i),bank?['customer']:['customer','host']],
  ]);
  if(bank) identities.push(['bookingapp','33000000-0000-4000-8000-000000000001',['customer']]);
  for (const [username,id,roles] of identities) {
    const actual = inspect(await humanToken(username, bank?bankPassword:password, { issuer: base, clientId, redirectUri }));
    assert.equal(actual.sub, id, 'Incorrect stable subject for ' + username + ' in ' + realm);
    assert.deepEqual(actual.resource_access[resource].roles.toSorted(), roles.toSorted());
    assert(!actual.resource_access[resource].roles.includes('operator'));
    assert.equal(actual.iss, base);
  }
  console.log(`Proved ${identities.length} demo logins in ${realm}.`);
}
