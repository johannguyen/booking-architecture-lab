import assert from 'node:assert/strict';
import { appendFileSync } from 'node:fs';
import { humanToken } from './keycloak.mjs';

const backends = [
  { name: '.NET', origin: 'http://localhost:8091' },
  { name: 'Rust', origin: 'http://localhost:8092' },
] as const;
const token = await humanToken('guest-one', process.env.BOOKING_GUEST_ONE_PASSWORD);
const headers = { authorization: 'Bearer '+token, 'content-type': 'application/json' };
const utcDay = Math.floor(Date.now()/86400000);
const date = (delta: number) => new Date((utcDay+delta)*86400000).toISOString().slice(0,10);

const workloads = [
  { cityId: 88, country: 'JP', propertyType: 'hotel', q: 'Tokyo Hotel', maxPrice: 32000, sort: 'relevance' },
  { country: 'JP', propertyType: 'apartment', sort: 'rating' },
  { maxPrice: 12000, sort: 'price' },
] as const;

type Room = { countryCode: string; cityId: number; propertyType: string; amount: number };
type Result = { name: string; elapsed: number; cache: string|null; source: string|null; error?: string };
type Job = { backend: typeof backends[number]; query: number };
type Profile = { title: string; jobs: Job[]; concurrency: number; caches: string[]; p95Budget: number };

async function search({backend, query}: Job): Promise<Result> {
  const started = performance.now();
  let cache: string|null = null, source: string|null = null;
  try {
    const filters = workloads[query % workloads.length];
    const response = await fetch(backend.origin+'/api/search', {
      method: 'POST', headers, signal: AbortSignal.timeout(20000),
      body: JSON.stringify({ ...filters, checkIn: date(120+query), checkOut: date(123+query),
        guests: 2+(Math.floor(query/3)%4), limit: 12 }),
    });
    cache = response.headers.get('x-booking-cache');
    source = response.headers.get('x-booking-search');
    assert.equal(response.status, 200);
    const {rooms} = await response.json() as {rooms: Room[]};
    assert.equal(rooms.length, 12);
    assert(rooms.every(r => r.amount > 0));
    if ('country' in filters) assert(rooms.every(r => r.countryCode === filters.country));
    if ('propertyType' in filters) assert(rooms.every(r => r.propertyType === filters.propertyType));
    if ('cityId' in filters) assert(rooms.every(r => r.cityId === filters.cityId));
    if ('maxPrice' in filters) assert(rooms.every(r => r.amount <= filters.maxPrice*3));
    return { name: backend.name, elapsed: performance.now()-started, cache, source };
  } catch (error) {
    return { name: backend.name, elapsed: performance.now()-started, cache, source, error: String(error) };
  }
}
function quantile(values: number[], percent: number) {
  const sorted = [...values].sort((a,b) => a-b);
  return sorted[Math.ceil(sorted.length*percent/100)-1];
}
const report = ['## Booking search: one million synthetic listings', '',
  '| Profile | Backend | Requests | p50 ms | p95 ms | p99 ms | Errors | Wrong source/cache |',
  '| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |'];
const failures: string[] = [];
async function run(profile: Profile) {
  const {jobs, concurrency, title, caches, p95Budget} = profile;
  const results: Result[] = [];
  let next = 0;
  const start = performance.now();
  await Promise.all(Array.from({length: concurrency}, async () => {
    while (next < jobs.length) results.push(await search(jobs[next++]));
  }));
  const rps = jobs.length*1000/(performance.now()-start);
  for (const backend of backends) {
    const rows = results.filter(r => r.name===backend.name);
    const values = rows.map(r => r.elapsed);
    const errors = rows.filter(r => r.error);
    const wrong = rows.filter(r => r.source!=='OPENSEARCH' || !caches.includes(r.cache??''));
    const p95 = quantile(values,95);
    report.push(`| ${title} | ${backend.name} | ${rows.length} | ${quantile(values,50).toFixed(1)} | ${p95.toFixed(1)} | ${quantile(values,99).toFixed(1)} | ${errors.length} | ${wrong.length} |`);
    if (p95>p95Budget || errors.length || wrong.length) {
      failures.push(`${title} ${backend.name}: p95 ${p95.toFixed(1)} ms (budget ${p95Budget}), ${errors.length} errors, ${wrong.length} wrong source/cache.`);
      for (const row of [...errors,...wrong.filter(r=>!r.error)].slice(0,3))
        failures.push(`  source=${row.source} cache=${row.cache} ${row.error??''}`);
    }
  }
  console.log(`${title}: ${jobs.length} requests, concurrency ${concurrency}, ${rps.toFixed(1)} req/s (both backends combined)`);
}

// Each cold request has different dates, so no search response can be reused.
// "Cold" here refers to Redis response misses, not an empty database or OS cache.
await run({title:'Uncached', jobs:Array.from({length:96},(_,query)=>({backend:backends[query%2],query})),
  concurrency:8,caches:['MISS','BYPASS'],p95Budget:750});

// Prime a separate set of keys once, then immediately exercise repeated popular searches.
const prime = Array.from({length:12},(_,i)=>({backend:backends[i%2],query:100+i}));
for (let i=0;i<prime.length;i+=4) {
  const warmed = await Promise.all(prime.slice(i,i+4).map(search));
  for (const result of warmed) {
  if (result.error || result.source!=='OPENSEARCH')
    failures.push(`Cache warmup: ${result.name} ${result.source} ${result.error??''}`);
  }
}
await run({title:'Cached',jobs:Array.from({length:192},(_,i)=>({backend:backends[i%2],query:prime[Math.floor(i/2)%prime.length].query})),
  concurrency:16,caches:['HIT'],p95Budget:300});

report.push('', 'Per-backend p95 limits: 750 ms uncached at concurrency 8; 300 ms cached at concurrency 16. Zero errors or unexpected search sources/cache results.', '');
console.log(report.join('\n'));
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, report.join('\n')+'\n');
assert.equal(failures.length,0,failures.join('\n'));
