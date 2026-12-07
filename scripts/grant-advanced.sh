#!/usr/bin/env bash
# Grant (or revoke) the `advanced` custom claim — "approved user" — on an
# account in the LOCAL Firebase Auth emulator. The e-mail is an argument on
# purpose: no allowlist is kept in this public repo.
#
#   scripts/grant-advanced.sh someone@example.com          # grant
#   scripts/grant-advanced.sh someone@example.com --revoke # revoke
#
# A missing account is created as a Google-provider user (emulator only), so
# it then shows up in the emulator's Google sign-in popup — just pick it.
# An already signed-in page picks the claim up on its next token refresh —
# sign out and in.
#
# Production (real Firebase project) is not wired yet; there this will be
# an Admin SDK call (setCustomUserClaims), never something the client does.
set -euo pipefail

EMAIL="${1:?usage: $0 <email> [--revoke]}"
CLAIMS='{"advanced":true}'
[[ "${2:-}" == "--revoke" ]] && CLAIMS='{}'

PROJECT="demo-fractals"
BASE="http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/projects/${PROJECT}"
# The emulator accepts "Bearer owner" as admin credentials; nothing real.
AUTH=(-H "Authorization: Bearer owner" -H "Content-Type: application/json")

lookup=$(curl -sf "${AUTH[@]}" -X POST "${BASE}/accounts:lookup" \
  -d "$(jq -n --arg e "$EMAIL" '{email: [$e]}')") || {
  echo "Auth emulator not reachable on 127.0.0.1:9099 — start it first." >&2; exit 1; }

uid=$(jq -r '.users[0].localId // empty' <<<"$lookup")
if [[ -z "$uid" ]]; then
  [[ "${2:-}" == "--revoke" ]] && { echo "No emulator account for ${EMAIL}." >&2; exit 1; }
  # The emulator accepts an unsigned JSON "id_token" for the google.com IdP.
  idtok=$(jq -cn --arg e "$EMAIL" '{sub: ("google-" + $e), email: $e, email_verified: true}')
  uid=$(curl -sf -H "Content-Type: application/json" -X POST \
    "http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/accounts:signInWithIdp?key=demo-key" \
    -d "$(jq -n --arg t "$idtok" '{requestUri: "http://localhost", returnSecureToken: true,
          postBody: ("providerId=google.com&id_token=" + ($t | @uri))}')" | jq -r '.localId')
  echo "+ created emulator account ${EMAIL}"
fi

curl -sf "${AUTH[@]}" -X POST "${BASE}/accounts:update" \
  -d "$(jq -n --arg u "$uid" --arg c "$CLAIMS" '{localId: $u, customAttributes: $c}')" >/dev/null

echo "✓ ${EMAIL} (uid ${uid}) → claims ${CLAIMS}"
