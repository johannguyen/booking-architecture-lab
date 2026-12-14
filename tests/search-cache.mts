import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { performance } from 'node:perf_hooks';
import { setTimeout as sleep } from 'node:timers/promises';
import { humanToken } from './keycloak.mjs';

type Room = {
  id: number; cityId: number; name: string; capacity: number; propertyType: 'hotel'|'apartment';
  price: number; amount: number; averageNightlyPrice: number; distanceKm?: number; rating?: number;
};
type Page = { rooms: Room[]; nextOffset?: number | null };
type City = { id: number; name: string; latitude?: number; longitude?: number };
const net = 'http://localhost:8091', rust = 'http://localhost:8092';
const token = await humanToken('guest-one', process.env.BOOKING_GUEST_ONE_PASSWORD);
const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
const base = { country: 'FI', checkIn: day(90), checkOut: day(93), guests: 1 };
type Cache = 'HIT' | 'MISS' | 'BYPASS';

async function query<T>(origin: string, path: string, body?: object, authorized = true) {
  const started = performance.now();
  const response = await fetch(origin + path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { ...(authorized ? {Authorization: 'Bearer ' + token} : {}),
      ...(body === undefined ? {} : {'Content-Type': 'application/json'}) },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(10_000),
  });
  const result = await response.text();
  return { status: response.status, cache: response.headers.get('x-booking-cache') as Cache | null,
    ms: performance.now() - started, data: (response.ok ? JSON.parse(result) : result) as T };
}
function ok<T>(res: {status:number; data:T}): T {
  assert.equal(res.status, 200, JSON.stringify(res));
  return res.data;
}
const catalog = ok(await query<{cities:City[]}>(net, '/api/catalog'));
const tampere = catalog.cities.find(c => c.name === 'Tampere');
assert(tampere && Number.isFinite(tampere.latitude) && Number.isFinite(tampere.longitude));
const catalogHit = await query(rust, '/api/catalog');
assert.equal(catalogHit.cache, 'HIT', 'Both runtimes can read the same catalog cache entry.');
assert.equal((await query(rust, '/api/catalog', undefined, false)).status,401,'Cache hits still require authentication.');

const search = (origin: string, filter: object) => query<Page>(origin, '/api/search', filter);
const tampereStay = { ...base, cityId: tampere.id, q: 'Tammer Ranta', minPrice: 11_000, maxPrice: 13_000, sort:'relevance' };
const one = ok(await search(net, tampereStay));
assert.equal(one.rooms.length,1);
assert.equal(one.rooms[0].name,'Tammer Ranta');
assert.equal(one.rooms[0].amount,36_000);
assert.equal(one.rooms[0].averageNightlyPrice,12_000);
assert.equal(ok(await search(rust, {...tampereStay, guests:3})).rooms.length,0);
assert.equal(ok(await search(net, {...tampereStay, minPrice:13_001, maxPrice:14_000})).rooms.length,0);
assert.equal(ok(await search(rust, {...tampereStay, minRating:5})).rooms.length,0,'Unrated properties must not pass a rating filter.');

const tokyo=catalog.cities.find(c=>c.name==='Tokyo');
assert(tokyo);
const typed={...base,country:'JP',cityId:tokyo.id,limit:4};
const hotels=ok(await search(net,{...typed,propertyType:'hotel'}));
assert.equal(hotels.rooms.length,4);
assert(hotels.rooms.every(room=>room.propertyType==='hotel'));
const hotelHit=await search(rust,{...typed,propertyType:'hotel'});
assert.equal(hotelHit.cache,'HIT');
assert.deepEqual(ok(hotelHit),hotels);
const apartments=await search(rust,{...typed,propertyType:'apartment'});
assert.notEqual(apartments.cache,'HIT','Hotel and apartment queries must not share a cache entry.');
assert.equal(ok(apartments).rooms.length,4);
assert(apartments.data.rooms.every(room=>room.propertyType==='apartment'));

const geo = { ...base, lat:tampere.latitude, lon:tampere.longitude, radiusKm:10, sort:'distance', limit:2, offset:0 };
const prime = await search(net, geo);
const first = ok(prime);
assert.equal(prime.cache,'MISS');
assert.equal(first.rooms.length,2);
assert.equal(first.nextOffset,2);
assert(first.rooms.every(r => r.distanceKm !== undefined && r.distanceKm >= 0 && r.distanceKm <= 10));
const second = ok(await search(rust,{...geo,offset:first.nextOffset}));
assert(second.rooms.length>0);
assert(first.rooms.every(r => second.rooms.every(s => r.id !== s.id)), 'Pagination must not repeat rooms.');
const equivalent = await search(rust, { ...geo, guests:1 });
assert.deepEqual(ok(equivalent),first);
assert.equal(equivalent.cache,'HIT', 'A hot search is shared across Rust and .NET.');
assert.equal((await query(net, '/api/search', geo, false)).status,401);

for (const bad of [{...geo,lat:120}, {...geo,lon:undefined}, {...geo, radiusKm:-1},
  {...tampereStay, minPrice:14000}, {...tampereStay, limit:1000},
  {...tampereStay, checkOut:base.checkIn}, {...tampereStay, sort:'unsupported'}]) {
  const r = await search(net,bad);
  assert.equal(r.status,400, JSON.stringify(r));
  assert.notEqual(r.cache,'HIT','Validation errors must not be cached.');
}

const percentile = (numbers: number[], p: number) => numbers.toSorted((a,b) => a-b)[Math.ceil(numbers.length * p)-1].toFixed(1);
await search(rust,geo);
const samples = await Promise.all(Array.from({length:64},(_,i) => search(i%2 === 0 ? net : rust,geo)));
const hits = samples.filter(r => r.cache === 'HIT');
assert(samples.every(r => r.status === 200));
assert(hits.length >= 58, `Expected a shared cache for repeated concurrent requests, only ${hits.length} hits.`);
console.log(`Cold geo search: ${prime.ms.toFixed(1)}ms. Warm search: ${hits.length}/${samples.length} hits; HTTP p50=${percentile(samples.map(s=>s.ms),.5)}ms p95=${percentile(samples.map(s=>s.ms),.95)}ms (CI runner; not a production SLO).`);

const compose = (...args:string[]) => execFileSync('docker',['compose',...args],{stdio:'inherit',timeout:30_000});
if (process.env.BOOKING_TEST_SEARCH_INDEX === '1') {
  type Suggestions = {suggestions: {kind:string;label:string;cityId:number;country:string;query:string}[]};
  const endpoint = '/api/destinations?q=Tam';
  const indexed = async (origin:string) => {
    for(let i=0;i<80;i++) {
      const res = await fetch(origin+endpoint,{headers:{Authorization:'Bearer '+token},signal:AbortSignal.timeout(10000)});
      assert.equal(res.status,200);
      const data:Suggestions=await res.json();
      if(res.headers.get('x-booking-suggestions')==='OPENSEARCH' && data.suggestions.some(s=>s.kind==='city'&&s.cityId===tampere.id)) return data;
      await sleep(900);
    }
    throw Error('OpenSearch did not return the indexed Tampere suggestion.');
  };
  const n=await indexed(net), r=await indexed(rust);
  assert.deepEqual(n,r);
  assert(n.suggestions.some(s=>s.kind==='listing'&&s.label.includes('Tammer Ranta')));
  assert.equal((await query(rust,endpoint,undefined,false)).status,401);
  if (process.env.BOOKING_TEST_CACHE_OUTAGE === '1') {
    compose('--profile','search-index','stop','opensearch');
    try {
      const res = await fetch(rust+endpoint,{headers:{Authorization:'Bearer '+token},signal:AbortSignal.timeout(10000)});
      assert.equal(res.status,200);
      assert.equal(res.headers.get('x-booking-suggestions'),'FALLBACK');
      assert.deepEqual(ok(await search(rust,geo)),first);
    } finally { compose('--profile','search-index','start','opensearch'); }
  }
  console.log('PASS: indexed OpenSearch suggestions across both backends and authenticated SQL fallback.');
}
if (process.env.BOOKING_TEST_CACHE_OUTAGE === '1') {
  compose('stop','redis');
  try {
    await sleep(350);
    for (const origin of [net,rust]) {
      const r = await search(origin,geo);
      assert.equal(r.cache,'BYPASS','With Redis down, search must fail open.');
      assert.deepEqual(ok(r),first);
    }
  } finally { compose('start','redis'); }
}
console.log('PASS: location, radius and dates, prices, capacity, ratings, pagination, auth boundary and shared cache.');
