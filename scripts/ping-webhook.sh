#!/usr/bin/env bash
# POST /api/webhook-ping with SYNC_TOKEN. Prints only the status and JSON body (no token).
set -euo pipefail
TOKEN_FILE="${LABUREN_TOKEN_FILE:-/workspace/secrets/laburen-sync-token}"
URL="${LABUREN_URL:-https://laburen.lulox.com.ar}/api/webhook-ping"
TOKEN="${LABUREN_SYNC_TOKEN:-$(tr -d '\n' < "$TOKEN_FILE")}"
# Do not echo the token. Write the response code to fd 3 so it is not mixed with the body.
curl -sS -X POST "$URL" -H "authorization: Bearer ${TOKEN}" -H "content-type: application/json" -w "\nhttp %{http_code}\n"
