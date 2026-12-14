#!/bin/sh
set -eu
port="${LAB_KEYCLOAK_PORT:-8190}"
case "$port" in ''|*[!0-9]*) echo "Invalid Keycloak port" >&2; exit 1 ;; esac
printf '{"url":"http://localhost:%s","realm":"architecture-labs","clientId":"booking-web"}\n' "$port" > /usr/share/nginx/html/auth-config.json
