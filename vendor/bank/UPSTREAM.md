Simulated bank/rail source and SQL bootstrap based on from the same owner's bank-architecture-lab repository, commit 235575add5eafa3ff2ed1ddf03770e3ff8f54db7.
Only the ASP.NET bank API, dispatcher and simulator are copied. The bank lab can be used independently; the booking lab uses its own SQL databases and test balances and never connects to real payment rails.

Alongside this upstream snapshot, Booking adds a Keycloak machine-only boundary and idempotent wallet provisioning. The independently runnable Bank Lab handles its own end-user accounts and human login.
