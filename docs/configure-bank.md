# Configure bank payments

Booking runs its own Keycloak, SQL Server, and application containers. It does not start Bank or import Bank's identity realm. Browsing and quotes work without Bank credentials. Checkout requires a merchant registration.

## Get the connection details

Ask the Bank operator to register your app. Provide your approved receiving account, the app ID, and the exact callback URL. The Bank operator registers them and issues a client secret. For the local sample, ask for **`booking-checkout`**, account **`299999999988`** (`bookingapp`), and the callback **`http://localhost:8090/payment-return`**.

If you also operate Bank Lab, [register the merchant there](https://github.com/johannguyen/bank-architecture-lab/blob/main/docs/register-a-merchant.md). Start Bank **once**, not once per merchant. Bank issues the connection settings in its private `.merchant-credentials/booking-checkout.env` file. Do not copy Bank's whole `.env`; you don't need its administrator, database, or demo sign-in secrets.

## Configure Booking

Run `node scripts/setup-auth.mjs` in Booking Lab once to create **Booking's** local credentials. Copy the following Bank-issued values into Booking's private backend environment or pass the issued file explicitly to Docker Compose. This is the local Docker example; use HTTPS in a deployed environment.

```dotenv
BANK_API_URL=http://host.docker.internal:8081
BANK_TOKEN_ENDPOINT=http://host.docker.internal:8191/realms/banking-lab/protocol/openid-connect/token
BANK_APPROVAL_ORIGIN=http://localhost:8081
BANK_MERCHANT_CLIENT_ID=booking-checkout
BANK_MERCHANT_CLIENT_SECRET=<from the Bank operator>
BOOKING_BANK_RETURN_URL=http://localhost:8090/payment-return
BANK_ALLOW_INSECURE_HTTP=true
```

- **Server addresses**: `BANK_API_URL` and `BANK_TOKEN_ENDPOINT` must resolve from the Booking worker. Docker Desktop uses `host.docker.internal` for a Bank running on the host. On Linux, configure a reachable private host address/bind or use an HTTPS Bank endpoint; keep development service ports off the public internet.
- **Browser address**: `BANK_APPROVAL_ORIGIN` is the Bank page the guest opens.
- **Return URL**: Bank must have exactly the callback configured in `BOOKING_BANK_RETURN_URL`. Register it before changing it in Booking.
- **Secret**: Only the Booking worker uses it. Never put it in React code, screenshots, logs or Git. In deployed environments load it from your secret manager, use HTTPS and set `BANK_ALLOW_INSECURE_HTTP=false`.

Start Booking:

```bash
docker compose up --build -d
```

Or leave Booking's `.env` untouched and explicitly use the separate connection file:

```bash
docker compose --env-file .env --env-file /path/to/booking-checkout.env up --build -d
```

Add `--profile search-index` before `up` for OpenSearch autocomplete. Without credentials, search and quotes still work but the API rejects checkout before holding inventory. If Bank is temporarily unavailable **after configuration**, the worker retries the durable pending payment; a browser error does not authorize or duplicate it.

## Verify

1. Visit [Booking](http://localhost:8090), sign in as `user1` with Booking's own `LAB_DEMO_PASSWORD`, and book **Tammer Ranta** in Tampere.
2. On Bank, sign in again as `user1` using **Bank's** demo password, choose your funding account, and approve with PIN `1111`. The destination is visibly **BookingApp**. Return to Booking and wait for confirmation from the Bank status check.
3. Cancel before the payout is queued to test a full refund. A separate confirmed stay triggers an automatic payout to the assigned host 5 minutes after checkout.

To run the integration test against a disposable Booking database, set `BANK_TEST_DEMO_PASSWORD` in your shell to the Bank's local `LAB_DEMO_PASSWORD`, then use the same merchant configuration as the worker. The test changes the checkout time of one reservation it creates. If you started Compose with `-p another-name`, set `BOOKING_TEST_PROJECT` to that project.

```bash
BOOKING_TEST_ADVANCE_LOCAL_DB=1 node --env-file=.env --env-file=/path/to/booking-checkout.env tests/hosted-lifecycle.mts
```

A future webshop registers a separate client and configures its own app. Neither app starts a new bank for it.
