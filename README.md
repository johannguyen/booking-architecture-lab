# Booking Architecture Lab

A local, production-pattern booking system on **React + TypeScript**, two independent **ASP.NET Core 10 MVC** and **Rust/Axum** HTTP APIs, and **SQL Server**. All users, balances, channel requests and payments are simulated. Do not expose this lab to an untrusted network.

## Run

```sh
node scripts/setup-auth.mjs
docker compose -f identity.compose.yaml up -d   # Start once, for all labs
docker compose up --build -d
```

| URL | API |
|---|---|
| http://localhost:8090 | Route requests across both backends, automatically fail over on an unavailable backend |
| http://localhost:8091 | .NET only |
| http://localhost:8092 | Rust only |

Both booking backends start in the **same booking Compose project**. The separate identity project starts one Keycloak at [localhost:8190](http://localhost:8190) for Booking, standalone Bank Lab, and any later lab. Sign in with **guest-one**, **guest-two**, or **operator** using the corresponding local password from your ignored `.env`. Create a test profile and wait for the booking worker to provision its funded bank wallet. Choose a city, room, and dates; get a quote and confirm. Only the operator can change pricing, import channel bookings or request payouts. Use **Interruption lab** to run isolated exercises. No scenario changes your real demo reservation, sends an email or charges a real account. If a port is already in use, edit the port values in `.env` (see `.env.example`). If an older lab started its own Keycloak, stop that instance first without deleting its volumes. Configure ports before initial Keycloak realm import; changing them later also requires updating the client allowlists. Restarting does not overwrite existing realm credentials. On Apple Silicon SQL Server targets AMD64 emulation; an x86-64 Docker machine is preferable for repeatable CI.

## What to inspect

- `backend-dotnet/`: controllers, SQL adapter and a separately runnable booking worker.
- `backend-rust/`: native Axum API and bounded SQL connection pool. No dependency on .NET to serve booking HTTP.
- `frontend/`: one responsive TypeScript UI for all entry points.
- `database/`: schema, atomic inventory and pricing procedures, worker jobs, API contract and isolated scenarios.
- `vendor/bank/`: pinned copy of the demo bank lab. Booking sends JSON over HTTP to the bank, which operates its own ledger, worker and rail simulator.
- `identity/`: the shared architecture-labs realm used by both apps. The browser uses authorization code + PKCE, and server-side bank calls use separate payment and provisioning clients. No bank credentials or arbitrary bank-account attachment are available to the browser.
- `gateway/`: Nginx routing and fallback. It does not replay a POST once sent; preserve the idempotency key and retry explicitly if the outcome is uncertain.
- `tests/full-stack.mjs`: two-port contract and race checks, simulated payment and refund, and failover verification in GitHub Actions.

See [architecture and scenario details](docs/architecture.md).

## Scope

This is a runnable lab with production design patterns, not a production deployment. Keycloak browser login and service identities are real; the local Keycloak development mode, pre-created demo users and simulated bank are not production infrastructure. Countries are seeded catalog data; all money is test EUR, stored in integer cents. The confirmation mailbox is simulated, and regional failover scenarios model decisions inside one database; this Compose stack is not geographically replicated. The SQL database and workers are shared infrastructure, not independent per API.

## Bank-hosted approval demo

The optional hosted setup uses the **separate Bank Lab** rather than Booking's bundled simulator. It is still all simulated money. Use the matching Bank Lab source that implements payment intents.

1. In Booking, run `node scripts/setup-auth.mjs`, then `docker compose -f identity.compose.yaml up -d keycloak` and `docker compose -f identity.compose.yaml run --rm --no-deps identity-demo-upgrade`. One Keycloak process serves the Booking realm `architecture-labs` and the distinct Bank realm `banking-lab`.
2. From the updated standalone Bank Lab, stop any older Bank container using port 8081, then run `docker compose -p bank-hosted up --build -d`. The new project name retains your old Bank demo data separately. Its private Docker gateway alias is `lab-bank-gateway`; the bank approval page opens at `http://localhost:8081`.
3. If the bundled Booking app is running, stop it without deleting its volumes. From Booking run:
   ```sh
   docker compose -p booking-hosted -f compose.yaml -f compose.hosted.yaml up --build -d
   ```
4. Open [Booking](http://localhost:8090) and follow [Test it locally](#test-it-locally). Sign into each app separately; both demo logins use the local `LAB_DEMO_PASSWORD`.

Booking starts an idempotent payment intent and polls its settled/declined outcome using a narrowly scoped service credential. Only the authenticated bank customer can authorize the debit. Booking never sees the bank token or account number, and browser redirects do not authorize or confirm anything. Declined or expired bank intents release inventory. Ambiguous bank responses keep the booking pending. The Bank credits the simulated `bookingapp` account. Booking schedules a full host payout for **5 minutes after checkout** (11:00 UTC on the checkout date for these demo listings). Before a payout is queued, **Cancel and refund** returns the full amount to the original payer. A payout already queued or settled blocks that cancellation; post-payout disputes and host clawbacks are outside the hosted flow. The existing bundled scenarios still demonstrate a post-payout refund adjustment.

The existing bundled mode still runs with the regular Booking Compose file. If upgrading an already imported identity volume, add exact `/payment-return` redirects to the `booking-web` client for your configured Booking ports; existing realms are not overwritten on restart. The new `banking-lab` realm is imported if absent. Do not remove application data volumes to make identity config changes.

Once both stacks are up, `node --env-file=.env tests/hosted-checkout.mjs` checks the two issuers, payer-only approval, exactly one debit across Bank API runtimes, confirmed Booking settlement, and decline releasing the room.

### Demo users and rental catalog

The seeded catalog adds 63 priced apartments across 21 cities in 17 countries. Each belongs to `host1`, `host2`, or `host3`. Prices and settlement are in simulated EUR throughout the lab. For a known example, **Tammer Ranta** in Tampere belongs to **host1** and starts at **€120/night**.

Read the shared demo password from `LAB_DEMO_PASSWORD` in Booking's local, ignored `.env`. The two independent sign-ins use the same local sample password, not a shared token.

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
4. To test payout without waiting for a future stay, run the automated test against a disposable lab database started with the `booking-hosted` Compose project name. It creates its own reservations and changes one test reservation's checkout timestamp in SQL (there is no clock override in the customer API):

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

The check compares results across engines, tests filters and pagination, and measures repeated requests on your local stack. On a disposable **bundled** Compose stack, add `BOOKING_TEST_CACHE_OUTAGE=1` to stop Redis briefly and verify SQL fallback. Set `BOOKING_REDIS_URL=` in `.env` and recreate both API containers to disable caching without stopping the lab.

Redis is capped at 64 MB with [least-recently-used eviction](https://redis.io/docs/latest/develop/reference/eviction/). This is a working lab, not a benchmark for millions of listings. At that scale I would shard a separate geo/search index, publish availability and price changes into it, and keep the SQL reservation path authoritative.

### OpenSearch autocomplete

[Booking.com's published OpenSearch case study](https://opensearch.org/case-studies/migrating-booking-coms-autocomplete-workload-at-scale-to-opensearch/) covers accommodation autocomplete. The lab uses OpenSearch for destination and listing suggestions. Its main search narrows inventory by location and dates before ranking, inspired by [Airbnb's location retrieval write-up](https://airbnb.tech/ai-ml/transforming-location-retrieval-at-airbnb-a-journey-from-heuristics-to-reinforcement-learning/), not a copy of Airbnb's private stack or ranking models.

Add `--profile search-index` when you start Booking. OpenSearch stays on a private Docker network, has no published port, and can be rebuilt from the SQL catalog. No reservation, payment, account or user records are sent to the index. If the index is missing or offline, submitting a search still works.

```bash
docker compose --profile search-index up --build -d
BOOKING_TEST_SEARCH_INDEX=1 node --env-file=.env tests/search-cache.mts
```

For the cross-lab hosted setup, keep its Compose project and both Compose files; add the same profile when starting Booking. The optional switch avoids running a JVM just to try checkout on a smaller Docker machine. Do not expose this development OpenSearch node to the internet.
