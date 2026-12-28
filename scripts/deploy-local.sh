#!/usr/bin/env bash
# Deploy an approved revision to a local Docker Engine; never run from ordinary CI.
set -euo pipefail

die() { printf '%s\n' "$*" >&2; exit 1; }

case "${1:-}" in
  --plan|--apply) [[ $# -eq 2 ]] || die "Usage: bash scripts/deploy-local.sh --plan|--apply APPROVED_MAIN_SHA" ;;
  *) die "Usage: bash scripts/deploy-local.sh --plan|--apply APPROVED_MAIN_SHA" ;;
esac
mode="$1"
approved="$2"
[[ "$approved" =~ ^[0-9a-f]{40}$ ]] || die "Pass the full 40-character approved main commit."

root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd -P)"
cd -- "$root"
[[ "$(git rev-parse HEAD)" == "$approved" ]] || die "HEAD is not the approved commit."
[[ -z "$(git status --porcelain --untracked-files=normal)" ]] || die "Use a clean checkout before releasing."

live_main="$(git ls-remote --exit-code origin refs/heads/main)" || die "Could not verify the live main branch. Check access to origin."
[[ "$live_main" == "$approved"$'\t'refs/heads/main ]] || die "The approved commit is not the current main on origin."

# Prevent a remote Docker context or broad network binding by accident.
if [[ -n "${DOCKER_CONTEXT:-}" || -z "${DOCKER_HOST:-}" ]]; then
  context="${DOCKER_CONTEXT:-$(docker context show)}"
  endpoint="$(docker context inspect "$context" --format '{{.Endpoints.docker.Host}}')"
else
  endpoint="$DOCKER_HOST"
fi
case "$endpoint" in
  unix:///*|npipe:////./pipe/*) ;;
  *) die "This release supports only a local Unix socket or Windows named pipe." ;;
esac

export BIND_ADDRESS=127.0.0.1 BANK_BIND_ADDRESS=127.0.0.1
compose=(docker compose --project-directory "$root" --file "$root/compose.yaml")
"${compose[@]}" config --quiet
if [[ "$mode" == --plan ]]; then
  printf 'Validated local Compose for %s. No services started.\n' "$approved"
  exit 0
fi
printf 'Applying approved local release %s\n' "$approved"
"${compose[@]}" up --build --detach
"${compose[@]}" ps
