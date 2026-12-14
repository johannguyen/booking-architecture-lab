# Destination autocomplete

`GET /api/destinations?q=lis` requires Booking sign-in. Both API adapters return
`{ "suggestions": [{ "kind": "city", "label": "Lisbon", "cityId": 3,
"country": "PT", "query": "Lisbon" }] }` with up to eight city/listing matches.
`query` is the human-readable label. `cityId` remains the authoritative city filter;
the main room search, live availability and checkout still use SQL Server.

When the stack sets `OPENSEARCH_URL`, the single existing Booking worker reads a
public catalog snapshot through its read-only worker procedure action. It
runs on startup and every 20 seconds. Public city/room labels and country names,
fixed IDs and two-character country codes are the only indexed fields. Booking
identities, messages, profiles, host usernames, reviews, payments and live
inventory do not enter the index. Repeated catalog snapshots use the same
content-addressed index and document IDs. An alias switches atomically only
after successful bulk ingestion, so readers do not see a partial rebuild.
Do not scale the catalog publisher as a multi-writer system; a production
deployment needs designated publishing leadership or a change-data pipeline.

The search APIs use structured OpenSearch Boolean prefix queries, not scripts
or user-controlled query DSL. A 500 ms search budget bounds slow index calls;
if the service is disabled, unready, or unavailable, the endpoint tries the
public SQL catalog under a bounded fallback and may return an empty list.
Inspect `X-Booking-Suggestions: OPENSEARCH` or `FALLBACK` for the serving path.

The OpenSearch Project [Booking.com case study](https://opensearch.org/case-studies/migrating-booking-coms-autocomplete-workload-at-scale-to-opensearch/)
is the inspiration for the autocomplete component, not a claim that this lab
reproduces Booking.com's private search implementation.
