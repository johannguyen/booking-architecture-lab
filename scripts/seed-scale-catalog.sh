#!/bin/sh
set -eu
count=${1:-1000000}
case "$count" in ''|*[!0-9]*) echo "Use a listing count from 1 to 9000000." >&2; exit 2;; esac
# Use the SQL volume of the current Compose project. Set COMPOSE_PROJECT_NAME only
# if your existing Booking stack was started with a custom project name.
docker compose exec -T sql sh -c 'exec /opt/mssql-tools18/bin/sqlcmd -S localhost -U sa -P "$MSSQL_SA_PASSWORD" -C -I -b -v ScaleCount="$1"' sqlcmd "$count" < scripts/seed-scale-catalog.sql
