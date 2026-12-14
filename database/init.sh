#!/bin/sh
set -eu
for file in /database/0[1-7]-*.sql; do
  /opt/mssql-tools18/bin/sqlcmd -S sql -U sa -C -I -b -i "$file"
done
# Restrict the local demo values to a single safe token alphabet before SQLCMD expansion.
for value in "$BOOKING_API_PASSWORD" "$BOOKING_WORKER_PASSWORD"; do
  case "$value" in ""|*[!a-zA-Z0-9_!.-]*) echo "Invalid booking DB password alphabet" >&2; exit 1 ;; esac
done
/opt/mssql-tools18/bin/sqlcmd -S sql -U sa -C -I -b -i /database/permissions.sql
