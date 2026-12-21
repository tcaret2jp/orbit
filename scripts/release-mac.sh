#!/bin/bash
# Build Orbit for Mac and put it in a draft release of the public tcaret2jp/orbit-releases (run on the Mac).
# Publish the draft on GitHub yourself: from then on every Orbit finds it and updates.
set -euo pipefail
cd "$(dirname "$0")/.."
REPO=tcaret2jp/orbit-releases
VERSION=$(node -p "require('./package.json').version")
if pgrep -f "dist/mac-arm64/Orbit.app" >/dev/null; then
  echo "dist/mac-arm64/Orbit.app is running: quit it first (⌘Q)." >&2
  exit 1
fi
npm run build:mac
ZIP="dist/Orbit-$VERSION-arm64-mac.zip"
DMG="dist/Orbit-$VERSION-arm64.dmg"
FEED="dist/latest-mac.yml"
for f in "$ZIP" "$DMG" "$FEED"; do [ -f "$f" ] || { echo "missing $f" >&2; exit 1; }; done
grep -q "^version: $VERSION\$" "$FEED" || { echo "$FEED is not for $VERSION" >&2; exit 1; }
gh release create "v$VERSION" --repo "$REPO" --draft --title "Orbit $VERSION" --notes "Orbit $VERSION" "$ZIP" "$DMG" "$FEED"
echo "Draft release v$VERSION made in $REPO. Publish it on GitHub to roll it out."
