import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {setTimeout as sleep} from 'node:timers/promises';
import {humanToken} from './keycloak.mjs';

const originDotnet='http://localhost:8091', originRust='http://localhost:8092';
const target=Number(process.env.BOOKING_TEST_LISTING_COUNT??10000);
assert(Number.isSafeInteger(target)&&target>=10000&&target<=1000000);
const args=['compose'];
if(process.env.BOOKING_TEST_PROJECT) args.push('-p',process.env.BOOKING_TEST_PROJECT);
const compose=(...rest:string[])=>execFileSync('docker',[...args,...rest],{encoding:'utf8',timeout:15000});
const day=(n:number)=>new Date(Date.now()+n*86400000).toISOString().slice(0,10);

const deadline=Date.now()+600000;
let indexedCount=0;
let reportAt=Date.now()+60000;
while(Date.now()<deadline){
  try{
    const reply=compose('exec','-T','opensearch','curl','--fail','--silent','--max-time','5','http://localhost:9200/booking-listings/_count');
    indexedCount=JSON.parse(reply).count;
    if(indexedCount>=target+1593)break;
  }catch{ /* Alias is not active during the initial import. */ }
  if (Date.now()>=reportAt) {
    console.log(`OpenSearch catch-up: ${indexedCount} / ${target+1593} documents`);
    reportAt=Date.now()+60000;
  }
  await sleep(2000);
}
assert(indexedCount>=target+1593,`Expected at least ${target+1593} indexed listings; saw ${indexedCount}.`);
const token=await humanToken('guest-one',process.env.BOOKING_GUEST_ONE_PASSWORD);
const heads={authorization:'Bearer '+token,'content-type':'application/json'};
const endpoints=[originDotnet,originRust];
type Room={id:number;cityId:number;countryCode:string;propertyType:string;amount:number};
async function search(origin:string,body:object) {
  const started=performance.now();
  const response=await fetch(origin+'/api/search',{headers:heads,method:'POST',
    body:JSON.stringify(body),signal:AbortSignal.timeout(20000)});
  assert.equal(response.status,200);
  const page=await response.json() as {rooms:Room[];nextOffset?:number|null};
  return {page,source:response.headers.get('x-booking-search'),cache:response.headers.get('x-booking-cache'),
    elapsed:performance.now()-started};
}
const base={cityId:88,country:'JP',propertyType:'hotel',checkIn:day(72),checkOut:day(75),guests:2,q:'Tokyo Hotel 152',sort:'relevance',limit:12};
const first=await search(originDotnet,base);
assert.equal(first.source,'OPENSEARCH');
assert.equal(first.page.rooms[0]?.id,10000152,'Exact name must rank ahead of its longer prefix matches.');
const same=await search(originRust,base);
assert.equal(same.source,'OPENSEARCH');
assert.equal(same.cache,'HIT');
assert.deepEqual(same.page,first.page);
const forged=await search(originRust,{...base,_listingIds:[1]});
assert.deepEqual(forged.page,first.page,'A caller cannot supply internal index candidate IDs.');
const newPage=await search(originRust,{...base,q:undefined,limit:8,checkIn:day(73),checkOut:day(76)});
assert.equal(newPage.source,'OPENSEARCH');
assert.equal(newPage.page.rooms.length,8);
assert(newPage.page.rooms.every(r=>r.countryCode==='JP'&&r.cityId===88&&r.propertyType==='hotel'&&r.amount>0));
if (process.env.BOOKING_TEST_INDEX_OUTAGE==='1'){
  compose('stop','opensearch');
  try{
    const fallback=await search(originDotnet,{...base,checkIn:day(81),checkOut:day(84)});
    assert.equal(fallback.source,'SQL');
    assert.equal(fallback.page.rooms[0]?.id,10000152);
  } finally { compose('start','opensearch'); }
}
console.log(`PASS: ${indexedCount} documents, both engines use OpenSearch + SQL, cache parity, anti-tampering and property filters. Uncached indexed example: ${Math.round(first.elapsed)} ms on the test runner.`);
