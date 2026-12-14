#!/bin/sh
set -eu

# Restrict sqlcmd interpolation to a known safe alphabet. Passwords are demo-only.
for password in "$BANK_APP_PASSWORD" "$RAIL_APP_PASSWORD"; do
  case "$password" in *[!A-Za-z0-9_@!.-]*|'') echo 'Unsupported character in app password.' >&2; exit 1 ;; esac
  [ "${#password}" -ge 12 ] || { echo 'App passwords must have at least 12 characters.' >&2; exit 1; }
done
exec /opt/mssql-tools18/bin/sqlcmd -S sql -U sa -C -I -b -i /database/schema.sql
