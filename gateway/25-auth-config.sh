#!/bin/sh
set -eu

identity="${BOOKING_IDENTITY_ORIGIN:-http://localhost:8190}"
bank="${BANK_APPROVAL_ORIGIN:-http://localhost:8081}"
mode="${BOOKING_PAYMENT_MODE:-hosted}"

# Restrict to a literal origin. No path, URL credentials, fragment, query,
# whitespace, or implicit JSON escaping. Plain HTTP is loopback-only.
valid_origin() {
  origin="$1"
  [ "$origin" = "$(printf '%s' "$origin" | tr -d '\r\n')" ] || return 1
  printf '%s\n' "$origin" | grep -Eq '^https://([A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?|\[[0-9A-Fa-f:]+\])(:[0-9]{1,5})?$|^http://(localhost|127\.0\.0\.1|\[::1\])(:[0-9]{1,5})?$' || return 1
  suffix="${origin##*:}"
  case "$suffix" in
    *[!0-9]*) ;;
    '') return 1 ;;
    *) [ "$suffix" -gt 0 ] && [ "$suffix" -le 65535 ] || return 1 ;;
  esac
}
valid_origin "$identity" || { echo "Invalid BOOKING_IDENTITY_ORIGIN" >&2; exit 1; }
ready=false
case "$mode" in
  hosted)
    valid_origin "$bank" || { echo "Invalid BANK_APPROVAL_ORIGIN" >&2; exit 1; }
    case "$bank" in http:*)
      [ "${BANK_ALLOW_INSECURE_HTTP:-false}" = true ] || { echo "Loopback BANK_APPROVAL_ORIGIN requires BANK_ALLOW_INSECURE_HTTP=true" >&2; exit 1; }
      ;;
    esac
    if [ "${BANK_MERCHANT_CONFIGURED:-false}" = true ] && [ -n "${BANK_API_URL:-}" ] && [ -n "${BANK_TOKEN_ENDPOINT:-}" ]; then
      ready=true
    fi
    ;;
  bundled) bank=''; ready=true ;;
  *) echo "Invalid payment mode" >&2; exit 1 ;;
esac
printf '{"url":"%s","realm":"architecture-labs","clientId":"booking-web","paymentMode":"%s","bankApprovalOrigin":"%s","paymentsConfigured":%s}\n' \
  "$identity" "$mode" "$bank" "$ready" > /usr/share/nginx/html/auth-config.json
