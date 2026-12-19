#!/bin/zsh
# Builds EvaHelper.app (Milestone 7) with the Command Line Tools Swift compiler and signs it with
# the self-signed "Eva Code Signing" identity, so macOS privacy grants survive rebuilds.
set -euo pipefail
cd "$(dirname "$0")/.."
OUT=helper/build/EvaHelper.app
mkdir -p "$OUT/Contents/MacOS"
# Same architecture as the Node that installed the native modules (Eva.app is built for it too).
ARCH=$(node -p 'process.arch === "arm64" ? "arm64" : "x86_64"')
swiftc -O -target "$ARCH-apple-macos13.0" -o "$OUT/Contents/MacOS/EvaHelper" helper/EvaHelper.swift \
  -framework AppKit -framework ApplicationServices -framework LocalAuthentication
cat > "$OUT/Contents/Info.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>CFBundleIdentifier</key><string>com.eva.helper</string>
  <key>CFBundleName</key><string>EvaHelper</string>
  <key>CFBundleDisplayName</key><string>Eva Helper</string>
  <key>CFBundleExecutable</key><string>EvaHelper</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>1.0</string>
  <key>CFBundleVersion</key><string>1</string>
  <key>LSMinimumSystemVersion</key><string>13.0</string>
  <key>LSUIElement</key><true/>
  <key>NSHighResolutionCapable</key><true/>
</dict></plist>
PLIST
# EVA_SIGN_IDENTITY=- signs ad hoc (npm run package:adhoc), for Macs without the local certificate.
ID="${EVA_SIGN_IDENTITY:-Eva Code Signing}"
if [[ $ID != "-" ]] && ! security find-identity -p codesigning | grep -q "\"$ID\""; then
  echo "No \"$ID\" certificate on this Mac. Run ./scripts/setup.sh to create it, or build with: npm run package:adhoc" >&2
  exit 1
fi
codesign --force --sign "$ID" --identifier com.eva.helper --options runtime --timestamp=none "$OUT"
codesign --verify --strict "$OUT"
echo "built $OUT"
