# Persistent catalog and search benchmark

The default SQL Server volume receives 1,593 fictional hotels and apartments in 106 cities and 48 countries. The new catalog includes different guest capacities, base rates, ratings and booked nights. All amounts use demo EUR. Coordinates are approximate city centres, not property locations.

Normal startup applies a recorded seed version only once per database. An existing database gets the new catalog once; its current listings, rates and reservations are preserved. Ordinary Docker restarts keep the named SQL volume. Do not remove that volume unless you want to reset the lab.

## Add one million listings to your existing database

Keep your current Booking SQL volume. Run these once from the Booking repo after pulling the update:
```sh
docker compose --profile search-index up --build -d
sh scripts/seed-scale-catalog.sh 1000000
```
If checkout already needs an additional private env file, pass it to the first command as usual. If your Booking project was started with a custom `-p`, use the same project name for these commands (e.g. set `COMPOSE_PROJECT_NAME`). Do not use `down -v`: it deletes SQL and search volumes.

Use `10000` instead of `1000000` for a smaller first run. The loader commits batches and resumes without rewriting completed rows; running the same command a second time does not create duplicates. Startup only applies the ordinary one-time demo seed, never a million-row seed. Airbnb describes [9M+ active listings](https://news.airbnb.com/about-us/); this lab uses generated inventory, not scraped Airbnb data or a replica of its full platform.

## See what happens

1. **SQL Server owns the booking records.** The index worker copies public listing fields to the private OpenSearch `booking-listings` index in bounded batches. SQL Server change tracking lets it apply edits and new rows without rebuilding everything on normal restarts. The search volume keeps the index and its progress. If SQL change history has expired, the worker rebuilds a replacement index and switches the alias once complete.
2. **OpenSearch finds the candidates.** It narrows by geography, type and guest count, and orders a bounded set of up to 1,024 candidates for ordinary pages. SQL checks the same date, current availability, rating and stay-price constraints for that set before returning a page. Wide searches can rank within the candidate set rather than across the entire catalog; use tighter filters for exhaustive comparisons. Deep pages and throws/no useful first-page result fall back to SQL.
3. **SQL confirms checkout.** Neither the index nor Redis assigns a room. Checkout rechecks prices and claims the nights transactionally. If OpenSearch is offline, the API can still search SQL. An indexed page already cached for a few seconds may finish out its short cache lifetime.

Try **Tokyo → Hotels → 3 guests**. In the browser’s developer tools, open **Network**, select the `/api/search` response, and check its headers:
- `X-Booking-Search: OPENSEARCH`: OpenSearch selected the candidates and SQL verified them.
- `X-Booking-Search: SQL`: SQL handled retrieval too.
- `X-Booking-Cache: HIT`: a recent result was reused. Indexed and SQL results use separate Redis keys.

Check publication progress locally:
```sh
docker compose --profile search-index exec -T opensearch curl --fail --silent http://localhost:9200/booking-listings/_count
```
The cluster is private to Docker. The profile defaults to a 512 MB Java heap, not a 512 MB total memory limit. For deliberate larger runs you can set `BOOKING_OPENSEARCH_HEAP=1536m` before restarting the profile, if the machine can spare it. `BOOKING_LISTING_SEARCH=false` lets you compare the same SQL dataset without using the listing index for queries.

The optional **Booking one-million listing benchmark** GitHub workflow starts a disposable environment, fills SQL, waits for all documents to be copied into OpenSearch, then uses both public API engines. It also reports direct SQL timings, which are a baseline rather than a like-for-like HTTP comparison.


## Database upgrades

`docker compose up --build -d` runs the `sql-init` migrator before the APIs or workers start. It uses the existing Booking SQL database. The `dbo.BookingSchemaMigration` journal records each applied version and checksum; applied migrations are skipped. The versioned demo seeds keep their own markers. The one-million loader is still opt-in and does not run at startup.

For a new schema change, add an ordered file such as `database/09-add-listing-field.sql`. Do not edit an applied migration. Use plain T-SQL and standalone `GO` separators with no SQLCMD directives, and let the runner own the transaction. To evolve catalog data, add a new versioned insert or backfill rather than editing seed files. Back up the SQL volume before upgrading a database you need to keep.


### HTTP performance gate (one-million workflow)

On the indexed dataset, the benchmark mixes Tokyo hotel text search, Japan apartment ranking, and a worldwide price filter. There are 96 uncached requests at concurrency 8 and 192 prewarmed Redis requests at concurrency 16. Requests are divided equally between .NET and Rust. Each backend must meet p95 ≤ 750 ms uncached and p95 ≤ 300 ms cached, with no incorrect results, SQL fallbacks or unexpected cache outcomes. Uncached requests may report MISS or BYPASS; cached requests must report HIT. The run reports p50/p95/p99 and aggregate throughput for each profile. These are CI lab targets, not a production SLO. Direct SQL timing is reported separately and is not an end-to-end comparison.

The index publisher gathers changed listing IDs once per SQL change window, then reads that temporary list in ID order. A restart resumes from the last acknowledged page rather than scanning the full change history again for every batch.

Indexed search uses a small candidate window for ordinary pages and widens it if SQL removes too many candidates. The index is physically sorted by base price and listing ID for the common price sort. OpenSearch can reuse static candidate searches across different stay dates, while SQL still validates each uncached stay search.
