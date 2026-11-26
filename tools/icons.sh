#!/bin/sh
# Prepares the icons for three platforms from assets/icon-source.jpg.
#
# WHY THE METHODS DIFFER: an icon can be embedded into an executable
# only on Windows — there the PE format has a resource section. Mach-O
# (macOS) and ELF (Linux) have no such field at all, so the icon belongs
# not to the file but to its wrapper: the .app bundle or the .desktop
# shortcut.
set -e

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
SRC="$ROOT/assets/icon-source.jpg"
OUT="$ROOT/assets"

[ -f "$SRC" ] || { echo "no source image: $SRC"; exit 1; }

say() { printf '\033[1m%s\033[0m\n' "$*"; }

# Squareness is checked before the work: a non-square source gives a
# stretched icon, and that only becomes visible once it is in the system.
W=$(magick identify -format '%w' "$SRC")
H=$(magick identify -format '%h' "$SRC")
[ "$W" = "$H" ] || echo "WARNING: the source $W×$H is not square"

say "1/4 the PNG set"
mkdir -p "$OUT/png"
for s in 16 24 32 48 64 128 256 512 1024; do
  magick "$SRC" -resize "${s}x${s}" -strip "$OUT/png/icon-${s}.png"
done
echo "  $(ls "$OUT/png" | wc -l) sizes"

say "2/4 Windows .ico"
# Every size up to and including 256 goes into the .ico: Windows picks
# the right one for the context itself (file list, taskbar, Alt+Tab).
magick "$OUT/png/icon-16.png" "$OUT/png/icon-24.png" "$OUT/png/icon-32.png" \
       "$OUT/png/icon-48.png" "$OUT/png/icon-64.png" "$OUT/png/icon-128.png" \
       "$OUT/png/icon-256.png" "$OUT/ragana.ico"
echo "  ragana.ico: $(magick identify "$OUT/ragana.ico" | wc -l) images"

say "3/4 macOS .icns"
ICONSET="$OUT/ragana.iconset"
rm -rf "$ICONSET"; mkdir -p "$ICONSET"
# The names follow Apple's requirements exactly, otherwise iconutil refuses to build
magick "$SRC" -resize 16x16     "$ICONSET/icon_16x16.png"
magick "$SRC" -resize 32x32     "$ICONSET/icon_16x16@2x.png"
magick "$SRC" -resize 32x32     "$ICONSET/icon_32x32.png"
magick "$SRC" -resize 64x64     "$ICONSET/icon_32x32@2x.png"
magick "$SRC" -resize 128x128   "$ICONSET/icon_128x128.png"
magick "$SRC" -resize 256x256   "$ICONSET/icon_128x128@2x.png"
magick "$SRC" -resize 256x256   "$ICONSET/icon_256x256.png"
magick "$SRC" -resize 512x512   "$ICONSET/icon_256x256@2x.png"
magick "$SRC" -resize 512x512   "$ICONSET/icon_512x512.png"
magick "$SRC" -resize 1024x1024 "$ICONSET/icon_512x512@2x.png"

if command -v iconutil > /dev/null 2>&1; then
  iconutil -c icns "$ICONSET" -o "$OUT/ragana.icns"
  echo "  ragana.icns built"
else
  # iconutil exists only on macOS. ImageMagick can write .icns, but not
  # every size — so we honestly label the result as a fallback.
  magick "$OUT/png/icon-512.png" "$OUT/ragana.icns" 2>/dev/null \
    && echo "  ragana.icns built through magick (iconutil unavailable)" \
    || echo "  .icns not built: iconutil on macOS is required"
fi

say "4/4 Linux"
cp "$OUT/png/icon-256.png" "$OUT/ragana.png"
echo "  ragana.png (256×256)"

echo
ls -la "$OUT"/ragana.* 2>/dev/null | awk '{printf "  %-28s %8.1f KB\n", $9, $5/1024}'
