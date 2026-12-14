#!/bin/sh
set -eu
count=${1:-10000}
project=${BOOKING_SCALE_PROJECT:-booking-scale}
case "$count" in ''|*[!0-9]*) echo "Use a listing count from 1 to 9000000." >&2; exit 2;; esac
if [ "$project" != booking-scale ]; then
 case "$project" in booking-scale-*) ;; *) echo "Use a dedicated booking-scale project." >&2; exit 2;; esac
fi
docker compose -p "$project" exec -T sql sh -c 'exec /opt/mssql-tools18/bin/sqlcmd -S localhost -U sa -P "$MSSQL_SA_PASSWORD" -C -I -b -v ScaleCount="$1"' sqlcmd "$count" < scripts/seed-scale-catalog.sql
