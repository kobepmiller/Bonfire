#!/bin/bash
# Build a self-contained local Mac release with a standalone Node distribution.
set -euo pipefail
cd "$(dirname "$0")/.."
: "${NODE_RUNTIME:?Set NODE_RUNTIME to a standalone arm64 Node binary}"
: "${NODE_LICENSE:?Set NODE_LICENSE to the accompanying license file}"
[[ "$("$NODE_RUNTIME" -p 'process.platform+"-"+process.arch')" == darwin-arm64 ]]
if otool -L "$NODE_RUNTIME" | tail -n +2 | grep -vE '^[[:space:]]*(/usr/lib/|/System/Library/)' ; then
  echo 'Use a self-contained Node distribution.' >&2
  exit 1
fi
work=$(mktemp -d "$PWD/dist/build.XXXXXXXX")
trap 'rm -rf "$work"' EXIT
app="$work/release/Bonfire.app"
contents="$app/Contents"
resources="$contents/Resources"
mkdir -p "$contents/MacOS" "$resources" "$contents/Helpers"
cp "$NODE_RUNTIME" "$contents/Helpers/node"
cp "$NODE_LICENSE" "$resources/NODE-LICENSE"
cp mac/Info.plist "$contents"
cp mac/Bonfire.command LICENSE README.md bonfire.mjs split.mjs sessions.mjs identity.mjs alerts.mjs triage.mjs card.mjs cells.mjs usage.mjs terminal.mjs scene.mjs hd.mjs display.mjs demo.mjs web.html "$resources/"
clang -fobjc-arc -O2 -target arm64-apple-macos13.5 -framework AppKit mac/launcher.m -o "$contents/MacOS/Bonfire"
node tools/icon.mjs "$resources/Bonfire.icns"
# Local builds use ad-hoc signatures throughout. Public releases need
# Developer ID signing and notarization outside this local build.
codesign --force --sign - --timestamp=none "$contents/Helpers/node"
codesign --force --sign - --timestamp=none "$app"
codesign --verify --deep --strict "$app"
"$resources/Bonfire.command" --demo --summary > /dev/null
cp "mac/Bonfire Web.command" "$work/release/"
ditto -c -k --norsrc "$work/release" "$work/Bonfire-macOS-arm64.zip"
# Replace the generated bundle as a unit. Merging resources leaves retired
# modules behind, which invalidates the signature.
if [[ -d dist/Bonfire.app ]]; then mv dist/Bonfire.app "$work/old.app"; fi
if ! mv "$app" dist/Bonfire.app; then
  if [[ -d "$work/old.app" ]]; then mv "$work/old.app" dist/Bonfire.app; fi
  exit 1
fi
mv "$work/Bonfire-macOS-arm64.zip" dist/
