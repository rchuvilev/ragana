#!/bin/sh
# Prepares ~/.ragana/vendor/ — every library the program loads, as files
# we own. The directory is an argument, like tools/setup-model.sh: the
# program passes it (src/cli/setup.ts, `storeDir`) and the default is
# for a person running this by hand.
#
# WHY NOTHING IS A RUNTIME DEPENDENCY ANY MORE. Of onnxruntime-web's
# 140 MB the program loads 54: two WASM builds, their loaders and two
# bundles. Of @huggingface/transformers it loads ONE file, 1.1 MB,
# while the package drags onnxruntime-node (288 MB) and sharp (27 MB)
# behind it — and the native runtime is exactly the one that does not
# link on musl, which is the whole reason src/runtime.ts uses the web
# build. So `npx ragana` used to download 476 MB of which 54 could ever
# execute. Both packages are devDependencies now and the files that run
# are taken here instead: from node_modules in a development tree, from
# the CDN where there is nothing to copy from.
#
# WHAT THAT BUYS BESIDES BYTES: with no runtime dependency left there
# is no hoisted layout to repair, so tools/link-deps.mjs and the
# postinstall that ran it are gone, and src/cli/assets.ts names these
# files under ~/.ragana — a path no package manager rearranges.
#
# onnxruntime-common is BUNDLED rather than copied: it is 85 files of
# ES modules with relative imports between them, and copying those one
# by one while fixing the paths inside each is brittle.
#
# A STALE vendor/ is never refreshed from the CDN — bump a pinned
# version and the file already on disk stays. `rm -rf ~/.ragana/vendor`
# is the answer; a development tree re-copies from node_modules every
# run and does not have the problem.
set -e
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
VENDOR="${1:-$HOME/.ragana/vendor}"
mkdir -p "$VENDOR"

# The versions come from package.json and are written nowhere else: a
# vendored library from one release against a runtime pinned by another
# is exactly the mismatch that surfaces as an unreadable WASM error.
ver() {
  node -p "require('$ROOT/package.json').devDependencies['$1'].replace(/^[^0-9]*/, '')"
}

# take <package> <path within it> — into vendor/, under its own name.
#
# 🔴 THE PACKAGE IS NOT ALWAYS UNDER OUR OWN node_modules: in the
# repository it is, installed from npm it is HOISTED next to us, at
# <prefix>/node_modules/<pkg> while we sit at <prefix>/node_modules/ragana.
# A hardcoded relative path failed with ENOENT on the first real
# `npx ragana --index` and was invisible from the repository.
take() {
  _out="$VENDOR/$(basename "$2")"
  for _cand in \
    "$ROOT/node_modules/$1/$2" \
    "$ROOT/../$1/$2" \
    "$ROOT/../../node_modules/$1/$2"
  do
    [ -f "$_cand" ] && { cp "$_cand" "$_out"; return 0; }
  done
  [ -f "$_out" ] && return 0
  echo "--- fetching $1@$(ver "$1")/$2"
  # Renamed only once it is whole: a half-downloaded library would
  # otherwise look ready to the marker check and fail at the import.
  curl -fsSL -o "$_out.part" "https://cdn.jsdelivr.net/npm/$1@$(ver "$1")/$2"
  mv "$_out.part" "$_out"
}

# Which WASM variant ORT demands depends on which of its builds ends up
# loaded (ort.bundle vs ort.webgpu.bundle), and that is the library's
# own decision — so both are laid out. 53 MB of copies is cheaper than
# a 'no available backend found' crash on someone else's machine.
take onnxruntime-web dist/ort-wasm-simd-threaded.jsep.wasm
take onnxruntime-web dist/ort-wasm-simd-threaded.jsep.mjs
take onnxruntime-web dist/ort-wasm-simd-threaded.asyncify.wasm
take onnxruntime-web dist/ort-wasm-simd-threaded.asyncify.mjs
take onnxruntime-web dist/ort.bundle.min.mjs
take onnxruntime-web dist/ort.webgpu.bundle.min.mjs
take @huggingface/transformers dist/transformers.web.js

# onnxruntime-common: the sources first, then one self-contained file.
SRC=""
for cand in \
  "$ROOT/node_modules/onnxruntime-common" \
  "$ROOT/../onnxruntime-common" \
  "$ROOT/../../node_modules/onnxruntime-common"
do
  [ -f "$cand/dist/esm/index.js" ] && { SRC="$cand/dist/esm/index.js"; break; }
done
if [ -z "$SRC" ]; then
  # No node_modules to bundle from: the package is 60 KB, so the whole
  # tarball is cheaper than picking 85 files off a CDN one at a time.
  V="$(ver onnxruntime-common)"
  TMP="$VENDOR/.ort-common-src"
  rm -rf "$TMP" && mkdir -p "$TMP"
  echo "--- fetching onnxruntime-common@$V"
  curl -fsSL -o "$TMP/p.tgz" \
    "https://registry.npmjs.org/onnxruntime-common/-/onnxruntime-common-$V.tgz"
  # 🔴 JUDGED BY ITS RESULT, NOT BY tar's EXIT CODE. An npm tarball
  # carries no directory entries (measured: 0 in this one, against 85
  # files), and BusyBox tar matches member names literally — so asking
  # for `package/dist/esm` matches nothing, prints "not found in
  # archive" and exits 1, HAVING EXTRACTED all 85 files anyway because
  # the prefix does match their paths. GNU tar treats it as a prefix
  # and exits 0. Under `set -e` the BusyBox exit killed --setup after
  # the 471 MB of models had downloaded, i.e. the product did not
  # install on Alpine, Android or any BusyBox image.
  SRC="$TMP/package/dist/esm/index.js"
  tar -xzf "$TMP/p.tgz" -C "$TMP" package/dist/esm 2>/dev/null \
    || tar -xzf "$TMP/p.tgz" -C "$TMP" 2>/dev/null \
    || true
  [ -f "$SRC" ] || {
    echo "ERROR: onnxruntime-common sources not extracted to $SRC"
    exit 1
  }
fi
bun build "$SRC" --target browser --format esm --outfile "$VENDOR/ort-common.mjs"
rm -rf "$VENDOR/.ort-common-src"
# A control: no imports BY NAME may remain in the bundled file —
# otherwise it would again require node_modules on the user's machine.
if grep -qE "from['\"][a-z@][^'\"]*['\"]" "$VENDOR/ort-common.mjs"; then
  echo "ERROR: external imports remain in $VENDOR/ort-common.mjs"
  exit 1
fi

# Everything, or the run failed: src/assets.ts imports these by a
# literal path, and a missing one is 'Cannot find module' at startup
# rather than a readable 'not prepared'.
MISSING=""
for f in ort-wasm-simd-threaded.jsep.wasm ort-wasm-simd-threaded.jsep.mjs \
  ort-wasm-simd-threaded.asyncify.wasm ort-wasm-simd-threaded.asyncify.mjs \
  ort.bundle.min.mjs ort.webgpu.bundle.min.mjs transformers.web.js ort-common.mjs
do
  [ -f "$VENDOR/$f" ] || MISSING="$MISSING $f"
done
[ -z "$MISSING" ] || { echo "ERROR: vendor/ is incomplete:$MISSING"; exit 1; }

printf '%s: %s MB in %s files\n' "$VENDOR" \
  "$(( $(du -sk "$VENDOR" | cut -f1) / 1024 ))" "$(ls "$VENDOR" | wc -l | tr -d ' ')"
