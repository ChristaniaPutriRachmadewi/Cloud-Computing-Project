#!/usr/bin/env bash
set -euo pipefail

# Automated Functionality & RBAC API Test Script
# Usage:
#   ./scripts/test-api.sh http://localhost:8080
#   ./scripts/test-api.sh http://<EC2-PUBLIC-IP>

BASE_URL="${1:-http://localhost}"
BASE_URL="${BASE_URL%/}"

echo "============================================================"
echo "IT Support Ticketing System - Functionality API Test Suite"
echo "Target: ${BASE_URL}"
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

request() {
  local method="$1"
  local path="$2"
  local data="${3:-}"
  shift 3 || true

  local tmp
  tmp="$(mktemp)"
  local code

  if [ -n "$data" ]; then
    code="$(curl -sS -o "$tmp" -w "%{http_code}" -X "$method" \
      -H "Content-Type: application/json" \
      "$@" \
      --data "$data" \
      "${BASE_URL}${path}")"
  else
    code="$(curl -sS -o "$tmp" -w "%{http_code}" -X "$method" \
      "$@" \
      "${BASE_URL}${path}")"
  fi

  HTTP_CODE="$code"
  HTTP_BODY="$(cat "$tmp")"
  rm -f "$tmp"
}

assert_status() {
  local expected="$1"
  local step="$2"
  if [ "$HTTP_CODE" != "$expected" ]; then
    echo "[FAIL] ${step}: expected HTTP ${expected}, got HTTP ${HTTP_CODE}"
    echo "Response: ${HTTP_BODY}"
    exit 1
  fi
  echo "[PASS] ${step} (HTTP ${HTTP_CODE})"
}

# 1. Health Check
request GET "/health" ""
assert_status 200 "GET /health"
DB_STATE="$(extract_json_field "$HTTP_BODY" "database")"
if [ "$DB_STATE" != "connected" ]; then
  echo "[FAIL] Expected database=connected, got '${DB_STATE}'"
  exit 1
fi
echo "       Database status: ${DB_STATE}"

# 2. Create Ticket #1 (Requester)
request POST "/api/tickets" \
  '{"requesterId":"STU-TEST-01","requesterName":"Smoke Test User","title":"Campus VPN Disconnect","description":"VPN drops every 10 minutes on lab workstation","category":"Network","priority":"HIGH"}' \
  -H "x-user-role: requester"
assert_status 201 "POST /api/tickets (create ticket #1)"
TICKET_1="$(extract_json_field "$HTTP_BODY" "ticket.ticketId")"
PRIO_1="$(extract_json_field "$HTTP_BODY" "ticket.priority")"
if [ "$PRIO_1" != "High" ]; then
  echo "[FAIL] Expected normalized priority 'High', got '${PRIO_1}'"
  exit 1
fi
echo "       Created ticketId=${TICKET_1} (priority=${PRIO_1})"

# 3. List & Filter Tickets
request GET "/api/tickets?requesterId=STU-TEST-01&priority=High" ""
assert_status 200 "GET /api/tickets (filtered by requesterId & priority)"
COUNT="$(extract_json_field "$HTTP_BODY" "count")"
if [ "$COUNT" -lt 1 ]; then
  echo "[FAIL] Expected count >= 1, got ${COUNT}"
  exit 1
fi

# 4. Read Single Ticket
request GET "/api/tickets/${TICKET_1}" ""
assert_status 200 "GET /api/tickets/:ticketId"

# 5. Role Enforcement Checks (Requester must receive 403 Forbidden on staff-only actions)
request PUT "/api/tickets/${TICKET_1}" \
  '{"assignedTo":"tech-01"}' \
  -H "x-user-role: requester" \
  -H "x-requester-id: STU-TEST-01"
assert_status 403 "RBAC: requester blocked from assigning technician"

request PUT "/api/tickets/${TICKET_1}" \
  '{"priority":"Critical"}' \
  -H "x-user-role: requester" \
  -H "x-requester-id: STU-TEST-01"
assert_status 403 "RBAC: requester blocked from changing ticket priority"

request PUT "/api/tickets/${TICKET_1}" \
  '{"status":"RESOLVED","resolutionNote":"Unauthorized self-resolve"}' \
  -H "x-user-role: requester" \
  -H "x-requester-id: STU-TEST-01"
assert_status 403 "RBAC: requester blocked from resolving ticket"

# 6. Staff Assigns Technician (auto-transitions OPEN -> ASSIGNED)
request PUT "/api/tickets/${TICKET_1}" \
  '{"assignedTo":"tech-01","priority":"Critical"}' \
  -H "x-user-role: staff"
assert_status 200 "PUT /api/tickets/:ticketId (staff assign + priority update)"
STATUS_AFTER_ASSIGN="$(extract_json_field "$HTTP_BODY" "ticket.status")"
if [ "$STATUS_AFTER_ASSIGN" != "ASSIGNED" ]; then
  echo "[FAIL] Expected status ASSIGNED, got '${STATUS_AFTER_ASSIGN}'"
  exit 1
fi

# 7. Staff Resolves Ticket
request PUT "/api/tickets/${TICKET_1}" \
  '{"status":"RESOLVED","resolutionNote":"Reset VPN profile and updated client certificate"}' \
  -H "x-user-role: staff"
assert_status 200 "PUT /api/tickets/:ticketId (staff resolve with note)"
RESOLVED_AT="$(extract_json_field "$HTTP_BODY" "ticket.resolvedAt")"
if [ -z "$RESOLVED_AT" ]; then
  echo "[FAIL] Expected resolvedAt timestamp to be populated"
  exit 1
fi

# 8. Guard Check (Resolved ticket cannot be cancelled)
request DELETE "/api/tickets/${TICKET_1}" "" -H "x-user-role: requester" -H "x-requester-id: STU-TEST-01"
assert_status 400 "DELETE /api/tickets/:ticketId blocked for RESOLVED ticket"

# 9. Requester Closes Resolved Ticket
request PUT "/api/tickets/${TICKET_1}" \
  '{"status":"CLOSED"}' \
  -H "x-user-role: requester" \
  -H "x-requester-id: STU-TEST-01"
assert_status 200 "PUT /api/tickets/:ticketId (requester closes RESOLVED ticket)"
CLOSED_AT="$(extract_json_field "$HTTP_BODY" "ticket.closedAt")"
if [ -z "$CLOSED_AT" ]; then
  echo "[FAIL] Expected closedAt timestamp to be populated"
  exit 1
fi

# 10. Create Ticket #2 & Soft-Delete (Cancel)
request POST "/api/tickets" \
  '{"requesterId":"STU-TEST-02","requesterName":"Cancel Probe User","title":"Duplicate Printer Request","description":"Submitted twice by mistake","category":"Hardware","priority":"Low"}' \
  -H "x-user-role: requester"
assert_status 201 "POST /api/tickets (create ticket #2 for soft delete)"
TICKET_2="$(extract_json_field "$HTTP_BODY" "ticket.ticketId")"

request DELETE "/api/tickets/${TICKET_2}" "" \
  -H "x-user-role: requester" \
  -H "x-requester-id: STU-TEST-02"
assert_status 200 "DELETE /api/tickets/:ticketId (soft delete -> CANCELLED)"
CANCEL_STATUS="$(extract_json_field "$HTTP_BODY" "ticket.status")"
if [ "$CANCEL_STATUS" != "CANCELLED" ]; then
  echo "[FAIL] Expected status CANCELLED, got '${CANCEL_STATUS}'"
  exit 1
fi

echo "============================================================"
echo "ALL FUNCTIONALITY & RBAC TESTS PASSED"
echo "============================================================"
