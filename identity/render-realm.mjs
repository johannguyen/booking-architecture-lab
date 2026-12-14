import { writeFileSync } from 'node:fs';
import { demoUsers } from './demo-users.mjs';

const required = name => {
  const value = process.env[name];
  if (!value || value.length < 20) throw new Error('Run node scripts/setup-auth.mjs, then provide ' + name);
  return value;
};
const base = new URL(process.env.BOOKING_WEB_ORIGIN || 'http://localhost:8090').origin;
const dotnet = new URL(process.env.BOOKING_DOTNET_ORIGIN || 'http://localhost:8091').origin;
const rust = new URL(process.env.BOOKING_RUST_ORIGIN || 'http://localhost:8092').origin;
const origins = [...new Set([base, dotnet, rust].flatMap(o =>
  o.startsWith('http://localhost:') ? [o, o.replace('localhost', '127.0.0.1')] : [o]))];
const demoPassword = required('LAB_DEMO_PASSWORD');
const bundled = process.env.BOOKING_BUNDLED_PAYMENTS === 'true';
const paymentsApi = 'booking-payments-api';
const paymentRoles = ['transfers:create', 'transfers:read', 'transfers:return', 'accounts:write'];
const audience = client => ({
  name: client + ' audience', protocol: 'openid-connect', protocolMapper: 'oidc-audience-mapper',
  consentRequired: false, config: {'included.client.audience': client, 'id.token.claim': 'false', 'access.token.claim': 'true'},
});
const resource = clientId => ({clientId, enabled: true, bearerOnly: true, protocol: 'openid-connect',
  standardFlowEnabled: false, directAccessGrantsEnabled: false});
const service = (clientId, secret) => ({
  clientId, secret, enabled: true, protocol: 'openid-connect', clientAuthenticatorType: 'client-secret', publicClient: false,
  standardFlowEnabled: false, directAccessGrantsEnabled: false, serviceAccountsEnabled: true, fullScopeAllowed: false,
  protocolMappers: [audience(paymentsApi)],
});
const account = (clientId, roles) => ({
  username: 'service-account-' + clientId, enabled: true, serviceAccountClientId: clientId, clientRoles: {[paymentsApi]: roles},
});
const guest = (username, password, operator = false) => ({
  username, enabled: true, firstName: operator ? 'Demo' : 'Guest', lastName: operator ? 'Operator' : username.endsWith('one') ? 'One' : 'Two',
  email: username + '@example.invalid', emailVerified: true, requiredActions: [],
  credentials: [{type: 'password', temporary: false, value: password}],
  clientRoles: {'booking-api': operator ? ['customer', 'operator'] : ['customer']},
});
const target = process.argv[2] || '/realm/architecture-labs-realm.json';
writeFileSync(target, JSON.stringify({
  realm: 'architecture-labs', enabled: true, registrationAllowed: false, loginWithEmailAllowed: false,
  resetPasswordAllowed: false, sslRequired: 'none', accessTokenLifespan: 120, ssoSessionIdleTimeout: 1800,
  bruteForceProtected: true,
  roles: {client: {
    'booking-api': ['customer', 'operator', 'host'].map(name => ({name})),
    ...(bundled ? {[paymentsApi]: paymentRoles.map(name => ({name}))} : {}),
  }},
  clientScopeMappings: {
    'booking-api': [{client: 'booking-web', roles: ['customer', 'operator', 'host']}],
    ...(bundled ? {[paymentsApi]: [
      {client: 'booking-worker', roles: paymentRoles.slice(0, 3)},
      {client: 'booking-provisioner', roles: ['accounts:write']},
    ]} : {}),
  },
  clients: [
    resource('booking-api'),
    {clientId: 'booking-web', enabled: true, publicClient: true, protocol: 'openid-connect', standardFlowEnabled: true,
     directAccessGrantsEnabled: false, implicitFlowEnabled: false, fullScopeAllowed: false,
     redirectUris: origins.flatMap(o => [o + '/', o + '/payment-return']), webOrigins: origins,
     attributes: {'pkce.code.challenge.method': 'S256', 'post.logout.redirect.uris': origins.map(o => o + '/').join('##')},
     protocolMappers: [audience('booking-api')]},
    ...(bundled ? [resource(paymentsApi),
      service('booking-worker', required('BOOKING_WORKER_CLIENT_SECRET')),
      service('booking-provisioner', required('BOOKING_PROVISION_CLIENT_SECRET'))] : []),
  ],
  users: [
    guest('guest-one', required('BOOKING_GUEST_ONE_PASSWORD')),
    guest('guest-two', required('BOOKING_GUEST_TWO_PASSWORD')),
    guest('operator', required('BOOKING_OPERATOR_PASSWORD'), true),
    ...demoUsers('architecture-labs', demoPassword),
    ...(bundled ? [account('booking-worker', paymentRoles.slice(0, 3)),
      account('booking-provisioner', ['accounts:write'])] : []),
  ],
}, null, 2), {mode: 0o644});
