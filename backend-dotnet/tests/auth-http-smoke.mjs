import assert from 'node:assert/strict';
import {generateKeyPairSync, sign} from 'node:crypto';
import {createServer} from 'node:http';
import {spawn} from 'node:child_process';
const rsa = generateKeyPairSync('rsa', {modulusLength: 2048});
const wrong = generateKeyPairSync('rsa', {modulusLength: 2048});
const issuer = 'http://localhost:18910/realms/booking-lab';
const server = createServer((req, res) => {
  const write = data => res.setHeader('content-type', 'application/json').end(JSON.stringify(data));
  if (req.url === '/realms/booking-lab/.well-known/openid-configuration')
    return write({issuer, jwks_uri: issuer + '/protocol/openid-connect/certs'});
  if (req.url === '/realms/booking-lab/protocol/openid-connect/certs')
    return write({keys: [{...rsa.publicKey.export({format: 'jwk'}), kid: 'sample', alg: 'RS256', use: 'sig'}]});
  res.writeHead(404).end();
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const metadata = 'http://127.0.0.1:' + server.address().port + '/realms/booking-lab/.well-known/openid-configuration';
const port = 18926;
const host = 'http://127.0.0.1:' + port;
const args = [process.argv[2] ?? 'bin/Release/net10.0/BookingLab.dll'];
const app = spawn(process.env.DOTNET ?? 'dotnet', args, {env: {
  ...process.env, BOOKING_ROLE: 'api', BOOKING_PAYMENT_MODE: 'hosted', BANK_MERCHANT_CONFIGURED: '', Auth__AllowHttpMetadata: 'true', Auth__MetadataAddress: metadata,
  Auth__Issuer: issuer, ASPNETCORE_URLS: host, ConnectionStrings__Booking: '',
}});
let logs = '';
app.stdout.on('data', data => logs += data);
app.stderr.on('data', data => logs += data);
const started = new Promise((resolve, reject) => {
  app.on('error', reject);
  app.on('exit', code => reject(new Error('API stopped: ' + code)));
  app.stdout.on('data', data => { if (data.toString().includes('Now listening on:')) resolve(); });
});
const base64 = value => Buffer.from(JSON.stringify(value)).toString('base64url');
function jwt(overrides={}, roles=['customer'], key=rsa.privateKey) {
  const now = Math.floor(Date.now()/1000);
  const claims = {iss: issuer, aud: 'booking-api', sub: 'trusted-user', azp: 'booking-web', iat: now,
    exp: now + 90, resource_access: {'booking-api': {roles}}, ...overrides};
  const data = base64({alg: 'RS256', kid: 'sample', typ: 'JWT'}) + '.' + base64(claims);
  return data + '.' + sign('RSA-SHA256', Buffer.from(data), key).toString('base64url');
}
const req = (path, token, body) => fetch(host + '/api/' + path, {signal: AbortSignal.timeout(3000),
  method: body === undefined ? 'GET' : 'POST',
  headers: {'X-Account-Token': 'ignored', ...(token ? {Authorization: 'Bearer ' + token} : {}),
    ...(body === undefined ? {} : {'content-type': 'application/json'})},
  body: body === undefined ? undefined : JSON.stringify(body)});
try {
  await Promise.race([started, new Promise((_, reject) => setTimeout(() => reject(new Error('API startup timeout')), 10_000).unref())]);
  const health = await req('health');
  assert.equal(health.status, 503, 'health does not require token (no database configured)');
  assert.equal(health.headers.get('x-booking-backend'), 'dotnet');
  assert.equal((await req('catalog')).status, 401);
  const unconfigured = await req('reservations', jwt(), {});
  assert.equal(unconfigured.status, 503);
  assert.equal((await unconfigured.json()).code, 'PAYMENTS_NOT_CONFIGURED');
  assert.equal((await req('catalog', jwt())).status, 503, 'validated through internal discovery and public JWKS rewrite');
  for (const token of [
    jwt({iss: 'http://attacker.invalid/realms/booking-lab'}),
    jwt({aud: 'bank-api'}),
    jwt({aud: 'booking-api/'}),
    jwt({azp: 'booking-worker'}),
    jwt({exp: Math.floor(Date.now()/1000)-60}),
    jwt({sub: ''}),
    jwt({}, ['customer'], wrong.privateKey),
  ]) assert.equal((await req('catalog', token)).status, 401);
  assert.equal((await req('catalog', jwt({}, ['operator']))).status, 403);
  assert.equal((await req('catalog', jwt({resource_access: {'bank-api': {roles: ['customer']}}}))).status, 403);
  assert.equal((await req('pricing', jwt(), {subject: 'not-me', token: 'ignored'})).status, 403);
  assert.equal((await req('pricing', jwt({}, ['customer', 'operator']), {})).status, 503);
  assert.equal((await req('channels', jwt())).status, 403);
  assert.equal((await req('scenarios', jwt(), null)).status, 400, 'authorized scenarios require an object');
  assert.equal((await req('scenarios', jwt(), {})).status, 503, 'customer can invoke scenarios');
  console.log('PASS: JWT signature, issuer, audience, customer/operator permissions and internal discovery');
} catch (error) {
  console.error(logs);
  throw error;
} finally {
  app.kill();
  server.close();
}
