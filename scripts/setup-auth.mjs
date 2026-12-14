import { readFileSync, writeFileSync, chmodSync } from 'node:fs';
import { randomBytes } from 'node:crypto';

const p=new URL('../.env',import.meta.url);
let env='';
try { env=readFileSync(p,'utf8'); } catch (e) { if(e.code!=='ENOENT')throw e; }
const names=['LAB_DEMO_PASSWORD','BOOKING_KEYCLOAK_ADMIN_PASSWORD','BOOKING_GUEST_ONE_PASSWORD','BOOKING_GUEST_TWO_PASSWORD','BOOKING_OPERATOR_PASSWORD','BOOKING_WORKER_CLIENT_SECRET','BOOKING_PROVISION_CLIENT_SECRET'];
const added=names.filter(name=>!new RegExp('^'+name+'=.{20,}$','m').test(env));
if (added.length) {
  env=env.split(/\r?\n/).filter(line=>!added.some(name=>line.startsWith(name+'='))).join('\n').trimEnd();
  writeFileSync(p,env+'\n'+added.map(name=>name+'='+randomBytes(24).toString('base64url')).join('\n')+'\n',{mode:0o600});
}
chmodSync(p,0o600);
console.log('Local Booking identity credentials are saved in .env (ignored by Git).');
console.log('For hosted payments, set BANK_MERCHANT_CLIENT_SECRET to the credential issued by the separate Bank Lab.');
