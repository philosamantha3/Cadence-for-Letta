#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
OUT="${1:-build/Cadence for Letta.app}"
if [ -e "$OUT" ]; then echo "Choose a new build location. An app already exists at $OUT." >&2; exit 1; fi
CACHE=$(mktemp -d "${TMPDIR:-/tmp}/cadence.build.XXXXXXXX")
trap 'rm -rf -- "$CACHE"' EXIT
export COPYFILE_DISABLE=1
export CLANG_MODULE_CACHE_PATH="$CACHE/modules"
RES="$OUT/Contents/Resources"
mkdir -p "$CACHE/Cadence.iconset" "$OUT/Contents/MacOS" "$RES/app/public"
cp -X native/Info.plist "$OUT/Contents/"
cp -X package.json package-lock.json install-runtime.sh requirements.lock "$RES/"
cp -X app/{agents,apple,audio,connection,dependencies,server,tailnet}.mjs app/{duplex,listen,models,recognize,speak}.py "$RES/app/"
cp -X app/public/{index.html,mark.svg,wordmark.svg,orb.js,style.css,ui.js,audio.js,mic.js} "$RES/app/public/"
swiftc -target arm64-apple-macosx15.0 -O -file-prefix-map "$PWD"=. native/Setup.swift native/Connection.swift native/main.swift -o "$OUT/Contents/MacOS/Cadence" &
BUILD=$!
swiftc -target arm64-apple-macosx15.0 native/Icon.swift -o "$CACHE/icon"
"$CACHE/icon" "$CACHE/Cadence.iconset"
iconutil -c icns "$CACHE/Cadence.iconset" -o "$OUT/Contents/Resources/Cadence.icns"
wait "$BUILD"
swiftc -target arm64-apple-macosx15.0 -O -file-prefix-map "$PWD"=. native/VoiceRenderer.swift -o "$OUT/Contents/MacOS/VoiceRenderer"
codesign --force --sign - "$OUT/Contents/MacOS/VoiceRenderer"
codesign --force --sign - "$OUT"
codesign --verify --deep --strict "$OUT"
