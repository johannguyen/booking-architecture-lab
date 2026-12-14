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

1. In Booking, run `node scripts/setup-auth.mjs`, then `docker compose -f identity.compose.yaml up -d`. One Keycloak process serves the Booking realm `architecture-labs` and the distinct Bank realm `banking-lab`.
2. From the updated standalone Bank Lab, stop any older Bank container using port 8081, then run `docker compose -p bank-hosted up --build -d`. The new project name retains your old Bank demo data separately. Its private Docker gateway alias is `lab-bank-gateway`; the bank approval page opens at `http://localhost:8081`.
3. If the bundled Booking app is running, stop it without deleting its volumes. From Booking run:
   ```sh
   docker compose -p booking-hosted -f compose.yaml -f compose.hosted.yaml up --build -d
   ```
4. Open [Booking](http://localhost:8090), sign in as `guest-one`, create a demo profile, reserve a room, and choose **Continue to bank**. On the bank page sign in as `bank-demo`, use the demo account with enough balance, confirm or decline the displayed amount and payee, and return to Booking. The passwords are separate entries in Booking's local, ignored `.env`.

Booking starts an idempotent payment intent and polls its settled/declined outcome using a narrowly scoped service credential. Only the authenticated bank customer can authorize the debit. Booking never sees the bank token or account number, and browser redirects do not authorize or confirm anything. Declined or expired bank intents release inventory. Ambiguous bank responses keep the booking pending. Refunds and payouts for the hosted flow require a separate merchant operation and are not enabled in this demo.

The existing bundled mode still runs with the regular Booking Compose file. If upgrading an already imported identity volume, add exact `/payment-return` redirects to the `booking-web` client for your configured Booking ports; existing realms are not overwritten on restart. The new `banking-lab` realm is imported if absent. Do not remove application data volumes to make identity config changes.

Once both stacks are up, `node --env-file=.env tests/hosted-checkout.mjs` checks the two issuers, payer-only approval, exactly one debit across Bank API runtimes, confirmed Booking settlement, and decline releasing the room.
