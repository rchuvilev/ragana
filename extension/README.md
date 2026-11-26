# The Chrome extension

```sh
sh tools/build-extension.sh
```
→ `extension/dist/` (14.9 MB) → `chrome://extensions` → Developer mode
→ Load unpacked.

## What differs from the web and the APK

Only `manifest.json` and `sw.js`. The `core/*.mjs`, the web layer and the
PDF parser **are copied as the same files**, not duplicated.

## 🔴 MV3 forbids external scripts

`import('https://cdn.jsdelivr.net/...')` will be blocked by the CSP, so
Transformers.js and the WASM are bundled locally. The build checks that
not a single external URL is left in `app.js`.

The CSP requires `'wasm-unsafe-eval'` — without it onnxruntime will not
start.

## Why a tab and not a popup

A popup closes when it loses focus, while indexing runs for minutes. An
MV3 service worker is also evicted after ~30 s of idling, so all the
work happens on the `app.html` page. IndexedDB is shared, so no state is
lost.

## Size

Only `ort-wasm-simd-threaded.wasm` (13.6 MB) is taken from
`onnxruntime-web`. The jsep/jspi/asyncify variants (+69 MB) are not
needed on a phone.
