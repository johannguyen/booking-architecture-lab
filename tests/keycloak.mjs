import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';

export const issuer = process.env.BOOKING_TEST_ISSUER ?? 'http://localhost:8190/realms/architecture-labs';
const timeout = () => AbortSignal.timeout(10000);
const redirectUri = process.env.BOOKING_TEST_REDIRECT ?? 'http://localhost:8090/';
const encode = data => new URLSearchParams(data);
const decode = encoded => encoded.replaceAll('&amp;','&').replaceAll('&#38;','&').replaceAll('&#x26;','&');

export async function humanToken(username,password,options={}) {
  assert(password,'Set the demo password in .env');
  const authIssuer=options.issuer??issuer, clientId=options.clientId??'booking-web', callback=options.redirectUri??redirectUri;
  const verifier=randomBytes(48).toString('base64url');
  const state=randomBytes(24).toString('base64url');
  const challenge=createHash('sha256').update(verifier).digest('base64url');
  const start=await fetch(authIssuer+'/protocol/openid-connect/auth?'+encode({
    client_id:clientId,response_type:'code',redirect_uri:callback,scope:'openid',
    state,code_challenge:challenge,code_challenge_method:'S256',prompt:'login',
  }),{redirect:'manual',signal:timeout()});
  assert.equal(start.status,200,'Expected the Keycloak realm login page');
  const cookies=start.headers.getSetCookie().map(c=>c.split(';')[0]).join('; ');
  const html=await start.text();
  const action=html.match(/<form\b[^>]*\baction="([^"]*\/login-actions\/authenticate[^"]*)"/i)?.[1];
  assert(action,'Keycloak sign-in form not found');
  const loginUrl = new URL(decode(action),authIssuer);
  assert.equal(loginUrl.origin,new URL(authIssuer).origin);
  const end=await fetch(loginUrl,{method:'POST',redirect:'manual',headers:{cookie:cookies},
    body:encode({username,password,credentialId:''}),signal:timeout()});
  assert([302,303].includes(end.status),'Demo user sign-in failed');
  const returned=new URL(end.headers.get('location')??'');
  assert.equal(returned.origin,new URL(callback).origin);
  assert.equal(returned.searchParams.get('state'),state);
  const code=returned.searchParams.get('code');
  assert(code,'Missing code in Keycloak callback');
  const token=await fetch(authIssuer+'/protocol/openid-connect/token',{method:'POST',body:encode({
    grant_type:'authorization_code',client_id:clientId,redirect_uri:callback,code,code_verifier:verifier,
  }),signal:timeout()});
  assert.equal(token.status,200,'Authorization code exchange failed');
  const {access_token}=await token.json();
  assert(access_token);
  return access_token;
}

export async function machineToken(clientId,secret,authIssuer=issuer) {
  assert(secret,'Test client secret must be loaded from .env');
  const response=await fetch(authIssuer+'/protocol/openid-connect/token',{method:'POST',body:encode({
    grant_type:'client_credentials',client_id:clientId,client_secret:secret,
  }),signal:timeout()});
  assert.equal(response.status,200,'Service token request failed');
  return (await response.json()).access_token;
}

export function inspect(token) { return JSON.parse(Buffer.from(token.split('.')[1],'base64url')); }
