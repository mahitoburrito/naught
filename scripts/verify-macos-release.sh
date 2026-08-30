#!/bin/bash
set -euo pipefail

APP_PATH="${1:-}"
if [[ -z "$APP_PATH" ]]; then
  APP_PATH="$(find release -maxdepth 3 -type d -name 'OpenUI.app' -print -quit 2>/dev/null || true)"
fi
if [[ -z "$APP_PATH" || ! -d "$APP_PATH" ]]; then
  echo "usage: npm run verify:mac -- /path/to/OpenUI.app" >&2
  exit 2
fi

SIGNING_INFO="$(codesign -dvvv "$APP_PATH" 2>&1)"
TEAM_ID="$(sed -n 's/^TeamIdentifier=//p' <<<"$SIGNING_INFO")"
SIGNATURE="$(sed -n 's/^Signature=//p' <<<"$SIGNING_INFO")"
FLAGS="$(sed -n 's/^CodeDirectory .*flags=\([^ ]*\).*/\1/p' <<<"$SIGNING_INFO")"

if [[ -z "$TEAM_ID" || "$TEAM_ID" == "not set" || "$SIGNATURE" == "adhoc" ]]; then
  echo "OpenUI is not signed with an Apple Developer ID certificate." >&2
  exit 1
fi
if [[ "$FLAGS" != *runtime* ]]; then
  echo "OpenUI is signed without the hardened runtime." >&2
  exit 1
fi

codesign --verify --deep --strict --verbose=2 "$APP_PATH"
spctl --assess --type execute --verbose=2 "$APP_PATH"
xcrun stapler validate "$APP_PATH"

echo "Verified Developer ID signature, Team ID $TEAM_ID, hardened runtime, Gatekeeper acceptance, and notarization ticket."
