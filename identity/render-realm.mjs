import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { demoCheckoutRoles, demoUsers } from './demo-users.mjs';

const required = name => {
  const value=process.env[name];
  if (!value || value.length<20) throw new Error('Run node scripts/setup-auth.mjs, then provide '+name);
  return value;
};
const base = new URL(process.env.BOOKING_WEB_ORIGIN || 'http://localhost:8090').origin;
const dotnet = new URL(process.env.BOOKING_DOTNET_ORIGIN || 'http://localhost:8091').origin;
const rust = new URL(process.env.BOOKING_RUST_ORIGIN || 'http://localhost:8092').origin;
const origins = [...new Set([base, dotnet, rust].flatMap(o => o.startsWith('http://localhost:') ? [o, o.replace('localhost','127.0.0.1')] : [o]))];
const demoPassword=required('LAB_DEMO_PASSWORD');
const paymentsApi='booking-payments-api';
const bank = ['transfers:create','transfers:read','transfers:return','accounts:write'];
const audience = client => ({
  name: client+' audience', protocol:'openid-connect', protocolMapper:'oidc-audience-mapper',
  consentRequired:false, config:{'included.client.audience':client,'id.token.claim':'false','access.token.claim':'true'},
});
const resource=clientId=>({clientId,enabled:true,bearerOnly:true,protocol:'openid-connect',standardFlowEnabled:false,directAccessGrantsEnabled:false});
const service=(clientId,secret)=>({
  clientId,secret,enabled:true,protocol:'openid-connect',clientAuthenticatorType:'client-secret',publicClient:false,
  standardFlowEnabled:false,directAccessGrantsEnabled:false,serviceAccountsEnabled:true,fullScopeAllowed:false,
  protocolMappers:[audience(paymentsApi)],
});
const account=(clientId,roles)=>({
  username:'service-account-'+clientId,enabled:true,serviceAccountClientId:clientId,clientRoles:{[paymentsApi]:roles},
});
const guest=(username,password,operator=false)=>({
  username,enabled:true,firstName:operator?'Demo':'Guest',lastName:operator?'Operator':username.endsWith('one')?'One':'Two',
  email:username+'@example.invalid',emailVerified:true,requiredActions:[],
  credentials:[{type:'password',temporary:false,value:password}],
  clientRoles:{'booking-api':operator?['customer','operator']:['customer'],'bank-api':['customer']},
});
const vars={BANK_COMPARE_PORT:process.env.BANK_COMPARE_PORT||'8081',BANK_DOTNET_PORT:process.env.BANK_DOTNET_PORT||'8082',
  BANK_RUST_PORT:process.env.BANK_RUST_PORT||'8083',BANK_DEMO_PASSWORD:required('BANK_DEMO_PASSWORD'),
  BANK_OTHER_PASSWORD:required('BANK_OTHER_PASSWORD'),BANK_SERVICE_SECRET:required('BANK_SERVICE_SECRET'),
  BANK_READER_SECRET:required('BANK_READER_SECRET')};
for(const key of ['BANK_COMPARE_PORT','BANK_DOTNET_PORT','BANK_RUST_PORT']) {
  if(!/^\d+$/.test(vars[key]) || Number(vars[key])<1 || Number(vars[key])>65535) throw new Error('Invalid '+key);
}
const expand=value=>typeof value==='string'?value.replace(/\$\{([A-Z_]+)\}/g,(match,key)=>{
  if(!(key in vars)) throw new Error('Unknown realm placeholder '+match);
  return vars[key];
}): Array.isArray(value)?value.map(expand):value&&typeof value==='object'?Object.fromEntries(Object.entries(value).map(([k,v])=>[k,expand(v)])):value;
const bankFragment=expand(JSON.parse(readFileSync(new URL('./bank-clients.json',import.meta.url),'utf8')));
const target=process.argv[2] || '/realm/architecture-labs-realm.json';
writeFileSync(target,JSON.stringify({
  realm:'architecture-labs',enabled:true,registrationAllowed:false,loginWithEmailAllowed:false,
  resetPasswordAllowed:false,sslRequired:'none',accessTokenLifespan:120,ssoSessionIdleTimeout:1800,
  bruteForceProtected:true,
  roles:{client:{'booking-api':['customer','operator','host'].map(name=>({name})),[paymentsApi]:bank.map(name=>({name})), 'bank-api':bankFragment.roles.client['bank-api']}},
  clientScopeMappings:{
    'booking-api':[{client:'booking-web',roles:['customer','operator','host']}],
    [paymentsApi]:[
      {client:'booking-worker',roles:bank.slice(0,3)},
      {client:'booking-provisioner',roles:['accounts:write']},
    ],
    'bank-api':[
      {client:'bank-web',roles:['customer']},
      {client:'bank-integration',roles:['dashboard:read','accounts:read','accounts:write','transfers:create','transfers:read','transfers:return']},
      {client:'bank-readonly',roles:['accounts:read']},
    ],
  },
  clients:[
    resource('booking-api'),resource(paymentsApi),...bankFragment.clients.map(c=>({...c,fullScopeAllowed:false})),
    {clientId:'booking-web',enabled:true,publicClient:true,protocol:'openid-connect',standardFlowEnabled:true,
     directAccessGrantsEnabled:false,implicitFlowEnabled:false,fullScopeAllowed:false,
     redirectUris:origins.flatMap(o=>[o+'/',o+'/payment-return']),webOrigins:origins,
     attributes:{'pkce.code.challenge.method':'S256','post.logout.redirect.uris':origins.map(o=>o+'/').join('##')},
     protocolMappers:[audience('booking-api')]},
    service('booking-worker',required('BOOKING_WORKER_CLIENT_SECRET')),
    service('booking-provisioner',required('BOOKING_PROVISION_CLIENT_SECRET')),
  ],
  users:[
    guest('guest-one',required('BOOKING_GUEST_ONE_PASSWORD')),
    guest('guest-two',required('BOOKING_GUEST_TWO_PASSWORD')),
    guest('operator',required('BOOKING_OPERATOR_PASSWORD'),true),
    ...demoUsers('architecture-labs',demoPassword),
    ...bankFragment.users,
    account('booking-worker',bank.slice(0,3)),account('booking-provisioner',['accounts:write']),
  ],
},null,2),{mode:0o644});

// The production-style lab uses a distinct bank issuer and authentication session.
const checkoutRoles=demoCheckoutRoles;
const bankRealm={
  ...bankFragment,
  realm:'banking-lab',
  displayName:'Simulated Bank — payment approval',
  clients:[
    ...bankFragment.clients.map(c=>c.clientId==='bank-web'
      ? {...c,fullScopeAllowed:false,redirectUris:c.redirectUris.flatMap(uri=>[uri,uri+'approve-payment'])}
      : {...c,fullScopeAllowed:false}),
    {...service('booking-checkout',required('BOOKING_CHECKOUT_SECRET')),protocolMappers:[audience('bank-api')]},
  ],
  roles:{client:{'bank-api':[
    ...bankFragment.roles.client['bank-api'],...checkoutRoles.map(name=>({name})),
  ]}},
  clientScopeMappings:{'bank-api':[
    {client:'bank-web',roles:['customer']},
    {client:'bank-integration',roles:['dashboard:read','accounts:read','accounts:write','transfers:create','transfers:read','transfers:return']},
    {client:'bank-readonly',roles:['accounts:read']},
    {client:'booking-checkout',roles:checkoutRoles},
  ]},
  users:[...demoUsers('banking-lab',demoPassword),...bankFragment.users.map(user=>user.username==='bank-demo'
    ? {...user,id:'33333333-3333-4333-8333-333333333333'}
    : user.username==='bank-other' ? {...user,id:'44444444-4444-4444-8444-444444444444'} : user),{
    username:'service-account-booking-checkout',enabled:true,serviceAccountClientId:'booking-checkout',
    clientRoles:{'bank-api':checkoutRoles},
  }],
};
writeFileSync(join(dirname(target),'banking-lab-realm.json'),JSON.stringify(bankRealm,null,2),{mode:0o644});
