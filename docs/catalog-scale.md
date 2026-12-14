# Persistent catalog and search benchmark

The default SQL Server volume receives 1,593 fictional hotels and apartments in 106 cities and 48 countries. The new catalog includes different guest capacities, base rates, ratings and booked nights. All amounts use demo EUR. Coordinates are approximate city centres, not property locations.

Normal startup applies a recorded seed version only once per database. An existing database gets the new catalog once; its current listings, rates and reservations are preserved. Ordinary Docker restarts keep the named SQL volume. Do not remove that volume unless you want to reset the lab.

## Larger catalog on demand

The default catalog stays small enough for a laptop. Airbnb reports [9 million+ active listings](https://news.airbnb.com/about-us/); this optional dataset can generate up to 9,000,000 **synthetic** listings, plus the 1,593 demo listings. It does not import provider data or recreate their infrastructure.

Start a separate Compose project. Stop any running Booking project first if it uses the same ports. Use `down` without `-v` if you want to keep its data.

```sh
docker compose -p booking-scale up --build -d
sh scripts/seed-scale-catalog.sh 10000
```

On an adequately sized machine, run `sh scripts/seed-scale-catalog.sh 9000000` to grow that same benchmark database. This may take a long time and use substantial space. The script commits in 25,000-listing batches and resumes from previously committed data. Re-running at the same or a lower target does not insert, update or delete existing listings. Normal startup never runs it. Reuse `docker compose -p booking-scale` to address the same volume.

Bulk listings are returned by the normal search API but omitted from the initial catalog and its autocomplete index, so the browser never downloads millions of property records. Search cities, type, budget, guest capacity and minimum rating as usual. The current geo filter uses the centre of each city.

To time the shared SQL search procedure without HTTP or cache overhead:

```sh
docker compose -p booking-scale exec -T sql sh -c 'exec /opt/mssql-tools18/bin/sqlcmd -S localhost -U sa -P "$MSSQL_SA_PASSWORD" -C -b -d BookingLab' < scripts/measure-scale-search.sql
```

CI exercises the normal seed and a 10,000-listing run, checks both API engines with the type filter, and verifies that hotel and apartment searches use different cache keys. The 9 million target is a capacity experiment, not a tested production latency or throughput claim.
