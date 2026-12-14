import assert from 'node:assert/strict';
import { demoUsers } from '../identity/demo-users.mjs';
import { humanToken, inspect, issuer } from './keycloak.mjs';

const password = process.env.LAB_DEMO_PASSWORD;
assert(password, 'Set LAB_DEMO_PASSWORD from the ignored local .env.');
const bankIssuer = process.env.BOOKING_TEST_BANK_ISSUER ?? issuer.replace('/realms/architecture-labs', '/realms/banking-lab');
const bankRedirect = process.env.BOOKING_TEST_BANK_REDIRECT ?? 'http://localhost:8081/';

for (const [realm, base, resource, clientId, redirectUri] of [
  ['architecture-labs', issuer, 'booking-api', 'booking-web', undefined],
  ['banking-lab', bankIssuer, 'bank-api', 'bank-web', bankRedirect],
]) {
  const identities = demoUsers(realm, password);
  for (const user of identities) {
    const actual = inspect(await humanToken(user.username, password, { issuer: base, clientId, redirectUri }));
    assert.equal(actual.sub, user.id, 'Incorrect stable subject for ' + user.username + ' in ' + realm);
    assert.deepEqual(actual.resource_access[resource].roles.toSorted(), user.clientRoles[resource].toSorted());
    assert(!actual.resource_access[resource].roles.includes('operator'));
    assert.equal(actual.iss, base);
  }
  console.log(`Proved ${identities.length} demo logins in ${realm}.`);
}
