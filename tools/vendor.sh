#!/bin/sh
# Prepares vendor/ — dependencies bundled into single files.
#
# onnxruntime-common consists of 21 ES modules with relative imports.
# Copying them one by one and fixing the paths inside each is brittle,
# so the package is pre-bundled into one self-contained file.
set -e
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
mkdir -p vendor
bun build node_modules/onnxruntime-common/dist/esm/index.js \
  --target browser --format esm --outfile vendor/ort-common.mjs
# A control: no imports BY NAME may remain in the bundled file —
# otherwise it would again require node_modules on the user's machine.
if grep -qE "from['\"][a-z@][^'\"]*['\"]" vendor/ort-common.mjs; then
  echo "ERROR: external imports remain in vendor/ort-common.mjs"
  exit 1
fi
printf 'vendor/ort-common.mjs: %s KB\n' "$(( $(wc -c < vendor/ort-common.mjs) / 1024 ))"
