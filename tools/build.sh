#!/bin/sh
# Building the executables for every platform.
#
#   sh tools/build.sh              for the current system
#   sh tools/build.sh windows      a cross build for Windows
#   sh tools/build.sh all          everything possible from here
#
# EVERYTHING IS INSIDE: the embedding model, the ONNX WASM runtime and
# the JS libraries are embedded into the binary. That is verified not by
# a file's presence but by running it with models/ and node_modules/
# TAKEN AWAY from disk — see tools/verify-standalone.sh
set -e

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DIST="$ROOT/dist"
VERSION="$(grep -o '"version": *"[^"]*"' "$ROOT/package.json" | head -1 | cut -d'"' -f4)"

cd "$ROOT"
mkdir -p "$DIST"

say() { printf '\033[1m%s\033[0m\n' "$*"; }
warn() { printf '\033[33m%s\033[0m\n' "$*"; }

# vendor/ is needed before the build: onnxruntime-common is bundled into one file
[ -f vendor/ort-common.mjs ] || sh tools/vendor.sh

TARGET="${1:-native}"

build_native() {
  say "build for the current system"
  bun build src/main.ts --compile --minify --outfile "$DIST/ragana"
  chmod +x "$DIST/ragana"
  printf '  %.1f MB\n' "$(echo "$(wc -c < "$DIST/ragana") / 1048576" | bc -l)"
}

build_windows() {
  say "build for Windows x64"
  # 🔴 --windows-icon WORKS ONLY WHEN BUILDING ON WINDOWS:
  # 'error: Using --windows-icon is only available when compiling on Windows'.
  # Hence the icon is embedded as a separate step through rcedit (see
  # below), and the metadata is set only on Windows itself.
  if [ "$(uname -s)" = "MINGW64_NT"* ] || [ -n "$WINDIR" ]; then
    bun build src/main.ts --compile --minify \
      --target=bun-windows-x64 \
      --windows-icon=./assets/ragana.ico \
      --windows-title="ragana" \
      --windows-publisher="hexstack" \
      --windows-version="${VERSION}.0" \
      --windows-description="Local RAG over your documents" \
      --outfile "$DIST/ragana.exe"
    echo "  the icon and metadata are embedded natively"
  else
    bun build src/main.ts --compile --minify \
      --target=bun-windows-x64 --outfile "$DIST/ragana.exe"
    warn "  the icon is NOT embedded: --windows-icon is available only on Windows"
    echo "  to add it, run this on Windows or through wine:"
    echo "    npx rcedit dist/ragana.exe \\"
    echo "      --set-icon assets/ragana.ico \\"
    echo "      --set-version-string ProductName ragana \\"
    echo "      --set-file-version ${VERSION}.0"
  fi
  printf '  %.1f MB\n' "$(echo "$(wc -c < "$DIST/ragana.exe") / 1048576" | bc -l)"
}

build_macos() {
  say "build for macOS arm64"
  bun build src/main.ts --compile --minify \
    --target=bun-darwin-arm64 --outfile "$DIST/ragana-macos"
  chmod +x "$DIST/ragana-macos"
  # Mach-O has no resource section, so the icon lives in the .app bundle
  sh tools/make-app.sh "$DIST/ragana-macos" "$DIST/ragana.app" || true
  printf '  %.1f MB\n' "$(echo "$(wc -c < "$DIST/ragana-macos") / 1048576" | bc -l)"
}

build_linux_desktop() {
  say "a Linux shortcut"
  # ELF has no place for an icon either — the .desktop file carries it
  cat > "$DIST/ragana.desktop" <<DESKTOP
[Desktop Entry]
Type=Application
Version=1.0
Name=ragana
GenericName=Local document search
Comment=RAG over your files: citations with a page number and a timecode
Exec=ragana --gui
Icon=ragana
Terminal=true
Categories=Utility;Office;
Keywords=rag;search;documents;
DESKTOP
  cp assets/ragana.png "$DIST/ragana.png"
  echo "  ragana.desktop + ragana.png"
  echo "  installation:"
  echo "    cp dist/ragana ~/.local/bin/"
  echo "    cp dist/ragana.png ~/.local/share/icons/hicolor/256x256/apps/"
  echo "    cp dist/ragana.desktop ~/.local/share/applications/"
}

case "$TARGET" in
  native)  build_native ;;
  windows) build_windows ;;
  macos)   build_macos ;;
  linux)   build_native; build_linux_desktop ;;
  all)     build_native; build_windows; build_macos; build_linux_desktop ;;
  *) echo "target: native | windows | macos | linux | all"; exit 1 ;;
esac

echo
ls -la "$DIST" 2>/dev/null | awk 'NR>3 {printf "  %-24s %8.1f MB\n", $9, $5/1048576}'
