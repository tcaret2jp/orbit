#!/bin/bash
# Check that the built Orbit.app carries a whole, valid signature (run on the Mac after electron-builder).
# Without it, a Mac that downloads Orbit says "Orbit is damaged and can't be opened" (see electron-builder.yml).
set -euo pipefail
cd "$(dirname "$0")/.."
APP=dist/mac-arm64/Orbit.app
[ -d "$APP" ] || { echo "missing $APP" >&2; exit 1; }
if ! codesign --verify --deep --strict --verbose=2 "$APP"; then
  echo "$APP is not signed properly: do not hand it out." >&2
  exit 1
fi
INFO=$(codesign -dv --verbose=4 "$APP" 2>&1)
grep -q '^Identifier=dev.tcaret2jp.orbit$' <<<"$INFO" || { echo "$APP is signed as another app:" >&2; grep '^Identifier=' <<<"$INFO" >&2; exit 1; }
if grep -q '^Info.plist=not bound' <<<"$INFO"; then
  echo "$APP: the signature does not cover Info.plist" >&2
  exit 1
fi
echo "$APP: signature OK"
# The zip is what updates install (src/main/updater.ts): its Orbit.app must be signed just the same.
VERSION=$(node -p "require('./package.json').version")
ZIP="dist/Orbit-$VERSION-arm64-mac.zip"
[ -f "$ZIP" ] || { echo "missing $ZIP" >&2; exit 1; }
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
/usr/bin/ditto -x -k "$ZIP" "$TMP"
codesign --verify --deep --strict "$TMP/Orbit.app" || { echo "$ZIP: the Orbit.app inside is not signed properly" >&2; exit 1; }
echo "$ZIP: signature OK"
