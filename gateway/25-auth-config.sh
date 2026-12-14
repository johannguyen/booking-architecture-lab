#!/bin/sh
set -eu
port="${LAB_KEYCLOAK_PORT:-8190}"
bank_port="${BANK_COMPARE_PORT:-8081}"
mode="${BOOKING_PAYMENT_MODE:-bundled}"
for n in "$port" "$bank_port"; do
  case "$n" in ''|*[!0-9]*) echo "Invalid lab port" >&2; exit 1 ;; esac
  [ "$n" -gt 0 ] && [ "$n" -le 65535 ] || exit 1
done
case "$mode" in hosted|bundled) ;; *) echo "Invalid payment mode" >&2; exit 1 ;; esac
printf '{"url":"http://localhost:%s","realm":"architecture-labs","clientId":"booking-web","paymentMode":"%s","bankApprovalOrigin":"http://localhost:%s"}\n' "$port" "$mode" "$bank_port" > /usr/share/nginx/html/auth-config.json
