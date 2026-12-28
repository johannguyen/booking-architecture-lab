# Booking Architecture Lab

A local, production-pattern booking system on **React + TypeScript**, two independent **ASP.NET Core 10 MVC** and **Rust/Axum** HTTP APIs, and **SQL Server**. All users, balances, channel requests and payments are simulated. Do not expose this lab to an untrusted network.

## Run

```sh
docker compose up --build -d
```

| URL | API |
|---|---|
| http://localhost:8090 | Route requests across both backends, automatically fail over on an unavailable backend |
| http://localhost:8091 | .NET only |
| http://localhost:8092 | Rust only |

Both backends share one Booking database and can serve the same frontend. Booking has its own Keycloak at [localhost:8190](http://localhost:8190). Use `user1` or `guest-one` with the corresponding password in Booking's checked-in `.env`. The passwords are public demo values for localhost only. Search, price quotes, and customer profiles work without Bank. The regular stack does not contain a Bank. Use the hosted setup below to enable payment, or explicitly run `docker compose -f compose.yaml -f compose.bundled.yaml up --build -d` for the older isolated interruption exercises.

## What to inspect

- `backend-dotnet/`: controllers, SQL adapter and a separately runnable booking worker.
- `backend-rust/`: native Axum API and bounded SQL connection pool. No dependency on .NET to serve booking HTTP.
- `frontend/`: one responsive TypeScript UI for all entry points.
- `database/`: schema, atomic inventory and pricing procedures, worker jobs, API contract and isolated scenarios.
- `vendor/bank/`: pinned copy of the demo bank lab. Booking sends JSON over HTTP to the bank, which operates its own ledger, worker and rail simulator.
- `identity/`: the independent Booking realm and demo users. The browser uses authorization code + PKCE, and server-side bank calls use separate payment and provisioning clients. No bank credentials or arbitrary bank-account attachment are available to the browser.
- `gateway/`: Nginx routing and fallback. It does not replay a POST once sent; preserve the idempotency key and retry explicitly if the outcome is uncertain.
- `tests/full-stack.mjs`: two-port contract and race checks, simulated payment and refund, and failover verification in GitHub Actions.

See [architecture and scenario details](docs/architecture.md).

## Scope

This is a runnable lab with production design patterns, not a production deployment. Keycloak browser login and service identities are real; the local Keycloak development mode, pre-created demo users and simulated bank are not production infrastructure. Countries are seeded catalog data; all money is test EUR, stored in integer cents. The confirmation mailbox is simulated, and regional failover scenarios model decisions inside one database; this Compose stack is not geographically replicated. The SQL database and workers are shared infrastructure, not independent per API.

## Connect Booking to Bank

Booking starts on its own and lets users browse inventory without Bank credentials. To enable checkout, [register the merchant in Bank Lab](https://github.com/johannguyen/bank-architecture-lab/blob/main/docs/register-a-merchant.md), then put the issued Bank URLs, client ID and secret in **Booking's ignored `.env.local`** or use the issued credential file directly. Follow [Configure bank payments](docs/configure-bank.md) for the exact commands and tests. Bank is a separate deployment with its own issuer and database. Booking calls Bank over HTTP locally or HTTPS in a deployed environment, not over a shared Docker network.

Once configured, Booking opens an idempotent payment intent. The customer signs in at Bank and explicitly approves. Bank credits the registered `bookingapp` account; Booking confirms from Bank's server-to-server status, not from the browser return. Booking requests the host payout 5 minutes after the scheduled 11:00 UTC checkout. A full refund before payout returns to the original payer.

### Demo users and rental catalog

The seeded catalog adds 1,593 demo hotels and apartments across 106 cities in 48 countries. Each belongs to `host1`, `host2`, or `host3`. Prices and settlement are in simulated EUR throughout the lab. For a known example, **Tammer Ranta** in Tampere belongs to **host1** and starts at **€120/night**.

For each sign-in, read `LAB_DEMO_PASSWORD` from that service's `.env` (or its private override). Bank and Booking use different demo passwords and do not share an issuer or token.

| Login | Bank demo PIN | Starting balance on a fresh Bank DB |
| --- | --- | ---: |
| `user1`, `user2`, `user3` | `1111`, `2222`, `3333` | €10,000 each |
| `host1`, `host2`, `host3` | `7777`, `8888`, `9999` | €10,000 each |
| `bookingapp` (Bank only) | `0000` | €1,000,000 |

The PIN is only a local demo confirmation, not a replacement for Bank sign-in. `bookingapp` is the merchant wallet; Booking uses a separate scoped service identity for refunds and payouts. Starting balances are not reapplied when applications restart.

### Test it locally

1. Open [Booking](http://localhost:8090), sign in as `user1`, and create a profile if prompted. Search Tampere, quote Tammer Ranta, and reserve.
2. Select **Continue to Bank**. Sign into Bank as `user1`, select that user's simulated account, enter `1111`, and approve. Return to Booking and wait for **Confirmed**. The guest balance falls and `bookingapp` is credited; `host1` is not paid yet.
3. Select **Cancel and refund** → **Confirm refund**. Wait for **Refunded**, then verify the original payer's balance is restored. The refund is not sent twice if the request is retried.
4. To test payout without waiting for a future stay, run the automated test against a disposable lab database. See [the test commands](docs/configure-bank.md#verify) for the distinct credentials the test needs. It creates its own reservations and changes one test reservation's checkout timestamp in SQL (there is no clock override in the customer API):

   ```bash
   BOOKING_TEST_ADVANCE_LOCAL_DB=1 node --env-file=.env tests/hosted-lifecycle.mts
   ```

   Add `BOOKING_TEST_FRESH_DB=1` only if no demo transactions have run, to also assert the exact starting balances. The test verifies both API runtimes, the original-payer refund, no payout before five minutes, and one payout to the assigned host after the deadline.

## Search and cache

Search by country, city or name, or choose a radius around a city. Pick dates and guest count, then optionally filter by average nightly price or minimum rating. Sort by relevance, price, rating, or distance. Distances use approximate demo city coordinates, not individual apartment addresses. Load more results without repeating the previous page.

Both APIs read the same SQL search projection and use the same private Redis cache. Catalog entries live for about a minute. Searches use a short TTL because availability, prices and ratings can change. If Redis is unavailable, browsing falls back to SQL. Quotes, holds, payments and refunds never depend on Redis; a result shown in search is not a guarantee of availability or price.

```bash
node --env-file=.env tests/search-cache.mts
```

The check compares results across engines, tests filters and pagination, and measures repeated requests on your local stack. On a disposable **bundled** Compose stack, add `BOOKING_TEST_CACHE_OUTAGE=1` to stop Redis briefly and verify SQL fallback. Set `BOOKING_REDIS_URL=` in your ignored `.env.local` and recreate both API containers to disable caching without stopping the lab.

Redis is capped at 64 MB with [least-recently-used eviction](https://redis.io/docs/latest/develop/reference/eviction/). This is a working lab, not a benchmark for millions of listings. At that scale I would shard a separate geo/search index, publish availability and price changes into it, and keep the SQL reservation path authoritative.

### OpenSearch autocomplete

[Booking.com's published OpenSearch case study](https://opensearch.org/case-studies/migrating-booking-coms-autocomplete-workload-at-scale-to-opensearch/) covers accommodation autocomplete. The lab uses OpenSearch for destination and listing suggestions. Its main search narrows inventory by location and dates before ranking, inspired by [Airbnb's location retrieval write-up](https://airbnb.tech/ai-ml/transforming-location-retrieval-at-airbnb-a-journey-from-heuristics-to-reinforcement-learning/), not a copy of Airbnb's private stack or ranking models.

OpenSearch starts with the normal Booking stack. OpenSearch stays on a private Docker network, has no published port, and can be rebuilt from the SQL catalog. No reservation, payment, account or user records are sent to the index. If the index is missing or offline, submitting a search still works.

```bash
docker compose up --build -d
BOOKING_TEST_SEARCH_INDEX=1 node --env-file=.env tests/search-cache.mts
```

Bank still runs separately. For a smaller SQL-only setup, stop OpenSearch if it is running (`docker compose stop opensearch`), then start with `COMPOSE_PROFILES='' docker compose up --build -d`. Do not expose this development OpenSearch node to the internet.


[Persistent catalog and scale benchmark](docs/catalog-scale.md)

### Frontend changes

`frontend/src/main.tsx` mounts React. App and feature views render from state and call typed actions; the hooks in `frontend/src/app/` own session state, request lifecycles, and booking workflow. Keep request transport and pure transformations in `frontend/src/lib/`. Keep UI-only markup and events in views.

Open an issue describing the behavior and acceptance criteria before changing it. Link a focused PR, include tests and relevant manual checks, then get independent review. Merge only after feedback is resolved and the PR's exact revision passes CI; don't bypass required checks. Run `npm ci`, `npm test`, and `npm run build` in `frontend/`. For a behavioral change, test through the browser route in the Docker lab, using only simulated payments.

Trip history loads through `features/trips/useReservations.ts`. Trip-management and refund forms each keep their request state in `useTripActions.ts`; the operator's versioned nightly pricing has a separate feature. The stay search stays in the existing `Booking` view and `useBooking` controller. Views do not perform REST calls, and API authorization remains on the server.

## SDLC and manual release

See [the manual local release runbook](docs/manual-local-release.md) for CI, approval, and deployment. Nothing deploys automatically.
