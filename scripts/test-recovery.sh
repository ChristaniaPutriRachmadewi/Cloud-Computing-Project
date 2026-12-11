#!/usr/bin/env bash
set -euo pipefail

# Automated Data Persistence & Container Failure/Recovery Verification Script
# Run from the repository root (where docker-compose.yml lives).
# Usage:
#   ./scripts/test-recovery.sh http://localhost
#   ./scripts/test-recovery.sh http://localhost:8080 "-f docker-compose.yml -f docker-compose.local.yml"

BASE_URL="${1:-http://localhost}"
BASE_URL="${BASE_URL%/}"
COMPOSE_FLAGS="${2:--f docker-compose.yml}"
BACKEND_CONTAINER="${BACKEND_CONTAINER:-ticketing-backend}"

echo "============================================================"
echo "IT Support Ticketing System - Persistence & Recovery Test"
echo "Target: ${BASE_URL}"
echo "Compose flags: ${COMPOSE_FLAGS}"
echo "============================================================"

extract_json_field() {
  local json="$1"
  local field="$2"
  if command -v node >/dev/null 2>&1; then
    printf '%s' "$json" | node -e "const d=JSON.parse(require('fs').readFileSync(0,'utf8')); let c=d; for(const k of '${field}'.split('.')) c=c[k]; console.log(c ?? '');"
  elif python3 --version >/dev/null 2>&1; then
    printf '%s' "$json" | python3 -c "import sys, json, functools; d=json.load(sys.stdin); v=functools.reduce(lambda a,k: a[k], '${field}'.split('.'), d); print('' if v is None else v)"
  else
    echo "Error: node or python3 is required to parse JSON responses." >&2
    exit 1
  fi
}

wait_for_health() {
  local max_attempts=30
  local attempt=1
  while [ "$attempt" -le "$max_attempts" ]; do
    local code
    code="$(curl -s -o /dev/null -w "%{http_code}" "${BASE_URL}/health" || true)"
    if [ "$code" = "200" ]; then
      echo "[PASS] /health returned HTTP 200 on attempt ${attempt}"
      return 0
    fi
    echo "       Waiting for /health (attempt ${attempt}/${max_attempts}, HTTP ${code})..."
    sleep 2
    attempt=$((attempt + 1))
  done
  echo "[FAIL] /health did not recover to HTTP 200 within timeout"
  exit 1
}

echo "--- Step 1: Verify initial /health ---"
wait_for_health

echo "--- Step 2: Create persistence probe ticket ---"
CREATE_RESP="$(curl -sS -X POST "${BASE_URL}/api/tickets" \
  -H "Content-Type: application/json" \
  -H "x-user-role: requester" \
  -d '{"requesterId":"PERSIST-01","requesterName":"Recovery Probe","title":"Persistence Verification Ticket","description":"Verifies ticket survives container restart and crash recovery","category":"Software","priority":"Medium"}')"
TICKET_ID="$(extract_json_field "$CREATE_RESP" "ticket.ticketId")"
if [ -z "$TICKET_ID" ]; then
  echo "[FAIL] Failed to create probe ticket: ${CREATE_RESP}"
  exit 1
fi
echo "[PASS] Created probe ticket: ${TICKET_ID}"

echo "--- Step 3: Data Persistence Test (docker compose down -> up -d) ---"
# shellcheck disable=SC2086
docker compose ${COMPOSE_FLAGS} down
# shellcheck disable=SC2086
docker compose ${COMPOSE_FLAGS} up -d
wait_for_health

FETCH_AFTER_DOWN="$(curl -sS "${BASE_URL}/api/tickets/${TICKET_ID}")"
FOUND_TITLE="$(extract_json_field "$FETCH_AFTER_DOWN" "title")"
if [ "$FOUND_TITLE" != "Persistence Verification Ticket" ]; then
  echo "[FAIL] Ticket lost after docker compose down/up: ${FETCH_AFTER_DOWN}"
  exit 1
fi
echo "[PASS] Data Persistence verified: ticket ${TICKET_ID} survived container recreation"

echo "--- Step 4: Failure / Recovery Test (unexpected backend process crash) ---"
# Note: 'docker kill' marks a container as manually stopped in Docker Engine, which
# intentionally suppresses restart policies. Killing the container's host PID with
# SIGKILL simulates a real unexpected crash (exit 137) so Docker's 'restart: always' triggers.
BACKEND_PID="$(docker inspect -f '{{.State.Pid}}' "${BACKEND_CONTAINER}")"
if [ -n "$BACKEND_PID" ] && [ "$BACKEND_PID" != "0" ] && command -v sudo >/dev/null 2>&1 && sudo -n true 2>/dev/null; then
  sudo kill -9 "${BACKEND_PID}"
  echo "       Simulated unexpected backend crash via SIGKILL on host PID ${BACKEND_PID}"
else
  docker exec "${BACKEND_CONTAINER}" kill -TERM 1
  echo "       Simulated unexpected backend exit via SIGTERM inside ${BACKEND_CONTAINER}"
fi
sleep 3
docker ps --filter "name=${BACKEND_CONTAINER}" --format "table {{.Names}}\t{{.Status}}"
wait_for_health

FETCH_AFTER_CRASH="$(curl -sS "${BASE_URL}/api/tickets/${TICKET_ID}")"
FOUND_AFTER_CRASH="$(extract_json_field "$FETCH_AFTER_CRASH" "ticketId")"
if [ "$FOUND_AFTER_CRASH" != "$TICKET_ID" ]; then
  echo "[FAIL] Ticket lookup failed after backend recovery: ${FETCH_AFTER_CRASH}"
  exit 1
fi
echo "[PASS] Failure/Recovery verified: ${BACKEND_CONTAINER} auto-restarted and ticket ${TICKET_ID} is intact"

echo "============================================================"
echo "ALL PERSISTENCE & RECOVERY TESTS PASSED"
echo "============================================================"
