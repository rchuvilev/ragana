#!/bin/sh
# Builds the unpacked Chrome extension into extension/dist/.
#
# The extension uses THE SAME core/*.mjs and web layer as the APK and
# the browser — they are copied, not duplicated. The only differences
# are manifest.json and sw.js.
set -e

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DIST="$ROOT/extension/dist"

rm -rf "$DIST"
mkdir -p "$DIST/core"

cp "$ROOT/extension/manifest.json" "$ROOT/extension/sw.js" "$DIST/"
cp "$ROOT/web/style.css" "$ROOT/web/app.js" "$ROOT/web/pdf-web.js" "$DIST/"
cp "$ROOT"/core/*.mjs "$DIST/core/"

# app.html instead of index.html — that is what the manifest calls it
cp "$ROOT/web/index.html" "$DIST/app.html"

# In the extension the layout is flat: '../core/' -> './core/'
sed -i "s#from '../core/#from './core/#g" "$DIST/app.js"

# 🔴 MV3 FORBIDS LOADING SCRIPTS FROM EXTERNAL DOMAINS.
# An import() from cdn.jsdelivr.net will be blocked by the CSP, so the
# library has to live locally.
VENDOR="$ROOT/node_modules/@huggingface/transformers/dist/transformers.web.js"
if [ -f "$VENDOR" ]; then
  mkdir -p "$DIST/vendor"
  cp "$VENDOR" "$DIST/vendor/transformers.js"
  # Only the basic SIMD variant: jsep (WebGPU), jspi and asyncify weigh
  # ~20 MB each and are not used on a phone — the WASM path takes
  # ort-wasm-simd-threaded.wasm.
  cp "$ROOT"/node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.wasm "$DIST/vendor/" 2>/dev/null || true
  sed -i "s#'https://cdn.jsdelivr.net/npm/@huggingface/transformers@4.3.2'#'./vendor/transformers.js'#" "$DIST/app.js"
  echo "the library is bundled locally (an MV3 CSP requirement)"
else
  echo "WARNING: no $VENDOR — the extension will not be able to load the model"
fi

COUNT=$(find "$DIST" -type f | wc -l)
SIZE=$(du -sh "$DIST" | cut -f1)
echo "done: $DIST ($COUNT files, $SIZE)"
echo
echo "Installation: chrome://extensions -> Developer mode -> Load unpacked -> $DIST"
