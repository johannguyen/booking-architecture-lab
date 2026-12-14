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
