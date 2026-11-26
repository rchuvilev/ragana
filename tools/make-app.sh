#!/bin/sh
# Builds a macOS .app bundle around the executable.
#
# Mach-O has NO resource section, so an icon cannot be embedded into the
# binary itself on any system. The bundle carries the icon: Finder shows
# the .app as one program even though an ordinary executable sits
# inside.
set -e

BIN="${1:?give the path to the binary}"
APP="${2:?give the path to the .app}"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
VERSION="$(grep -o '"version": *"[^"]*"' "$ROOT/package.json" | head -1 | cut -d'"' -f4)"

rm -rf "$APP"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources"

cp "$BIN" "$APP/Contents/MacOS/ragana"
chmod +x "$APP/Contents/MacOS/ragana"

if [ -f "$ROOT/assets/ragana.icns" ]; then
  cp "$ROOT/assets/ragana.icns" "$APP/Contents/Resources/ragana.icns"
else
  echo "warning: no assets/ragana.icns — there will be no icon"
fi

# CFBundleIconFile is given WITHOUT the extension — with it Finder will
# not pick the icon up. LSUIElement=false is mandatory: this is a TUI
# and it needs a terminal window, otherwise the program starts
# invisibly and looks like "nothing happened".
cat > "$APP/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN"
  "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleName</key>              <string>ragana</string>
  <key>CFBundleDisplayName</key>       <string>ragana</string>
  <key>CFBundleIdentifier</key>        <string>app.hexstack.ragana</string>
  <key>CFBundleVersion</key>           <string>${VERSION}</string>
  <key>CFBundleShortVersionString</key><string>${VERSION}</string>
  <key>CFBundleExecutable</key>        <string>ragana</string>
  <key>CFBundleIconFile</key>          <string>ragana</string>
  <key>CFBundlePackageType</key>       <string>APPL</string>
  <key>LSMinimumSystemVersion</key>    <string>11.0</string>
  <key>LSUIElement</key>               <false/>
  <key>NSHighResolutionCapable</key>   <true/>
</dict>
</plist>
PLIST

echo "  $APP built"
