# Architecture and invariants

```text
browser -> Keycloak sign-in -> nginx -> .NET MVC or Rust/Axum -> shared booking SQL Server
                                              ^
                 booking worker <------------| leases, jobs, outbox
                        |
                        +-> simulated bank API -> simulated payment rail
```

## Identity boundaries

- Humans authenticate to `booking-web` using Authorization Code + PKCE. The browser holds access tokens only in memory. Both API runtimes validate the realm issuer, signature, audience, expiry and client roles from the same realm, then inject the verified subject into the database request. JWTs intended for the bank or issued to a service are not guest tokens.
- The booking worker and wallet provisioner use separate confidential clients. The worker can submit, poll and return its own simulated transfers. Only the provisioner can open a wallet and it always uses the fixed lab funding limit. Bank transfer and wallet retries keep their original UUID.
- Booking and standalone Bank share one architecture-labs realm. Test users such as guest-one can sign in to both apps in the same browser session. They use different browser clients and token audiences, so logging in to one app does not give its access token access to the other app. Booking never exposes its internal payment API; its tokens use the separate booking-payments-api audience. Lab test accounts have no real value.
- HTTP and Keycloak development mode are restricted to the local demonstration. For a real deployment, enforce TLS end to end, use separate issuer and API audiences, secret storage, production Keycloak mode and current patch releases.

## Invariants

- **Booking:** one record per physical room and night. Both API runtimes use the same constraint and transaction. Checkout day is excluded. Roll back the entire hold on a competing night. The unique request key is scoped to the customer, and the same key cannot switch quotes.
- **Pricing:** nightly manual override and automated price are separate. A compare-and-set protects co-host edits. An immutable, time-limited checkout quote uses the authority, not the asynchronous search projection. The projection applies only newer versions.
- **Payment:** the inventory hold and bank outbox entry commit together. The worker claims a lease, then contacts the demo bank outside the transaction. Replays use the same UUID. Ambiguous results never authorize a second payment. An expired, unstarted payment can release a hold; in-flight work waits for a verified bank result. Refunds either reverse the settled original or use a separate compensating transfer after payout.
- **Mail and reviews:** confirmation and its durable outbox event commit together. The demo mailbox uses one delivery key. The read model stores review sum and count rather than reading each review. Its event marker and summary update commit together.
- **Messaging:** a booking row serializes sequence allocation; a client UUID deduplicates sends. Reservation reads return messages ordered by sequence.
- **Channel sync:** imported room-nights use the same unique key as checkout. If a feed arrives late, a conflict is recorded rather than silently displacing the owner of the night.
- **Regional outage:** do not confirm a booking without an authoritative writer. A pending intent can be replayed and may become unavailable. Real failover requires fencing the old primary and preserving confirmed writes.

## Run the interruption exercises

Choose a scenario and select **Run scenario**. The response includes the observed trace and result. The isolated scenarios deliberately inject failures into a fixture case: overlapping room claims, expired quote, payment timeout, stale worker, duplicate settlement, email retry, out-of-order pricing, concurrent price edits, external feed conflict, message replay, payout timeout, refund after payout, rating replay, regional partition, and a synthetic read burst. The read burst is an illustrative model, not a Redis benchmark. The real payment worker and cross-backend races are separately covered through Compose integration tests.

## Before adapting to production

Move the local Keycloak realm to a hardened HTTPS deployment with durable identity storage, MFA where required, credential rotation and centrally monitored access. Extend per-resource policy as needed, separate operations endpoints, use a real provider with signed events, tenant/audit boundaries and secrets management, add unambiguous recovery policies and monitored dead-letter queues, model fees, currencies and regional replication explicitly, and run concurrency/load/failure tests at the intended scale. Do not put these local default SQL credentials or the lab gateway on a public interface.

## Local verification versus integration

The unit suites test both HTTP adapters and the payment worker against the bank's response contract. The gateway can be exercised independently with HTTP stand-ins. Only the full Docker workflow verifies the complete SQL Server, booking, bank and rail stack together.


## Connect a new service to the shared Keycloak

Start identity.compose.yaml once. Attach the new API (not its database) to the external architecture-identity Docker network. Fetch discovery metadata and JWKS through http://lab-keycloak:8080/realms/architecture-labs and validate the public issuer http://localhost:8190/realms/architecture-labs exactly. Production uses a stable HTTPS issuer.

In Keycloak, create a resource client for the API, a browser client if needed (Authorization Code + PKCE S256 and exact redirect URLs), and separate confidential clients for workers. Assign only that API's roles and audience. Never reuse another API's audience or secret. On an existing persistent realm, configure new clients through the admin console or explicit provisioning; startup import is one-time.

Stop or rebuild either app without shutting down the identity project. Stopping Keycloak affects new sign-ins and refreshed tokens in both apps; already-issued valid tokens may still work until expiration while keys stay cached.
