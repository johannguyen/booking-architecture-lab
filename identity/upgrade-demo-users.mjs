import { demoCheckoutRoles, demoUsers } from './demo-users.mjs';

const origin = new URL(process.env.KEYCLOAK_INTERNAL_URL ?? 'http://keycloak:8080').origin;
const adminPassword = process.env.KEYCLOAK_ADMIN_PASSWORD;
const demoPassword = process.env.LAB_DEMO_PASSWORD;
if (!adminPassword || !demoPassword || demoPassword.length < 20) {
  throw new Error('Run node scripts/setup-auth.mjs before provisioning demo identities.');
}

async function tokenForAdmin() {
  const endpoint = origin + '/realms/master/protocol/openid-connect/token';
  const deadline = Date.now() + 180_000;
  do {
    try {
      const reply = await fetch(endpoint, {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(5_000),
        body: new URLSearchParams({
          grant_type: 'password', client_id: 'admin-cli',
          username: 'lab-admin', password: adminPassword,
        }),
      });
      if (reply.ok) {
        const { access_token } = await reply.json();
        if (typeof access_token === 'string') return access_token;
      } else if (reply.status === 401 || reply.status === 400) {
        throw new Error('Keycloak bootstrap administrator rejected the .env credentials.');
      }
    } catch (error) {
      if (!(error instanceof TypeError) && error.name !== 'TimeoutError') throw error;
    }
    await new Promise(resolve => setTimeout(resolve, 2_000));
  } while (Date.now() < deadline);
  throw new Error('Timed out waiting for the local Keycloak service.');
}

const token = await tokenForAdmin();
async function request(path, { method = 'GET', body, allow = [] } = {}) {
  const reply = await fetch(origin + '/admin/realms/' + path, {
    method,
    headers: {
      authorization: 'Bearer ' + token,
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    redirect: 'error',
    signal: AbortSignal.timeout(8_000),
  });
  if (!reply.ok) {
    if (allow.includes(reply.status)) return null;
    // Do not emit response bodies: admin errors can contain submitted content.
    throw new Error(`Keycloak ${method} ${path.split('?')[0]} returned HTTP ${reply.status}.`);
  }
  return reply.headers.get('content-type')?.includes('application/json') ? reply.json() : null;
}

async function requireClient(realm, name) {
  const clients = await request(`${realm}/clients?clientId=${encodeURIComponent(name)}`);
  const client = clients.find(entry => entry.clientId === name);
  if (!client) throw new Error(`Expected the existing ${name} client in ${realm}.`);
  return client.id;
}

async function role(realm, clientId, name) {
  const path = `${realm}/clients/${clientId}/roles/${encodeURIComponent(name)}`;
  if (!(await request(path, { allow: [404] }))) {
    await request(`${realm}/clients/${clientId}/roles`, {
      method: 'POST', body: { name }, allow: [409],
    });
  }
  return request(path);
}

async function ensureIdentities(realm, users) {
  // Partial import, unlike the standard create-user resource, retains caller-supplied UUIDs.
  for (const user of users) {
    const found = await request(`${realm}/users?username=${encodeURIComponent(user.username)}&exact=true`);
    if (found.some(existing => existing.id !== user.id)) {
      throw new Error(`Demo username conflict for ${user.username} in ${realm}; existing identity was not changed.`);
    }
  }
  await request(`${realm}/partialImport`, {
    method: 'POST', body: { ifResourceExists: 'SKIP', users },
  });
  for (const user of users) {
    const found = await request(`${realm}/users/${user.id}`, { allow: [404] });
    if (found?.username !== user.username) {
      throw new Error(`Missing stable identity for ${user.username} in ${realm}.`);
    }
  }
}

async function ensureClientScopes(realm, targetClient, sourceClient, roles) {
  const path = `${realm}/clients/${targetClient}/scope-mappings/clients/${sourceClient}`;
  const assigned = await request(path);
  const missing = roles.filter(role => !assigned.some(entry => entry.id === role.id));
  if (missing.length) await request(path, { method: 'POST', body: missing });
}

async function ensureUserRoles(realm, user, clientId, roles) {
  const path = `${realm}/users/${user}/role-mappings/clients/${clientId}`;
  const assigned = await request(path);
  const missing = roles.filter(role => !assigned.some(entry => entry.id === role.id));
  if (missing.length) await request(path, { method: 'POST', body: missing });
}

const booking = 'architecture-labs';
const bookingApi = await requireClient(booking, 'booking-api');
const bookingWeb = await requireClient(booking, 'booking-web');
const [bookingCustomer, hostRole] = await Promise.all(['customer', 'host'].map(name => role(booking, bookingApi, name)));
await ensureClientScopes(booking, bookingWeb, bookingApi, [hostRole]);
const bookingUsers = demoUsers(booking, demoPassword);
await ensureIdentities(booking, bookingUsers);
for (const user of bookingUsers) {
  await ensureUserRoles(booking, user.id, bookingApi,
    user.username.startsWith('host') ? [bookingCustomer, hostRole] : [bookingCustomer]);
}

const banking = 'banking-lab';
const bankApi = await requireClient(banking, 'bank-api');
const bookingCheckout = await requireClient(banking, 'booking-checkout');
const bankCustomer = await role(banking, bankApi, 'customer');
const roles = await Promise.all(demoCheckoutRoles.map(name => role(banking, bankApi, name)));
await ensureClientScopes(banking, bookingCheckout, bankApi, roles);
const service = await request(`${banking}/clients/${bookingCheckout}/service-account-user`);
await ensureUserRoles(banking, service.id, bankApi, roles);
const bankUsers = demoUsers(banking, demoPassword);
await ensureIdentities(banking, bankUsers);
for (const user of bankUsers) {
  await ensureUserRoles(banking, user.id, bankApi, [bankCustomer]);
}
console.log('Demo identities and hosted checkout roles are ready; existing users and credentials were preserved.');
