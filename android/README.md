# The Android wrapper

`sh tools/build-apk.sh` → `ragana.apk` (59 KB, signed v2+v3).

## Why not file://

The assets **cannot** be served through `file://`: the document gets an
opaque origin, which means **IndexedDB does not work** and module
workers do not load. And IndexedDB is the only storage shared by the
WebView, the Chrome extension and the browser — the very thing the
single code base was started for.

The solution: a virtual origin `https://ragana.localhost` plus
`shouldInterceptRequest`. COOP/COEP are set there as well — without them
there is no `SharedArrayBuffer`, and without that onnxruntime-web cannot
do multithreaded WASM.

## Why a bridge is needed

A WebView has no File System Access API. Hence:

| task | solution |
|---|---|
| choose a folder | `ACTION_OPEN_DOCUMENT_TREE` (SAF) |
| walk the tree | `DocumentsContract` in Java |
| read a file | `ContentResolver` → **base64** (the JS bridge cannot carry binary) |

All the web code touches the bridge only behind a `hasNative()` check,
so the same build runs in an ordinary browser unchanged.

## Building without Gradle

🔴 `aapt2` and `zipalign` exist **only for x86-64** — Google Maven does
not publish them for linux-aarch64 (checked for 8.2.0/8.1.0/7.4.2 →
404). They run through `qemu-x86_64 -L /opt/x86root`. The Java tools
(`d8`, `apksigner`) are cross-platform and run natively.

🔴 `-bootclasspath` is incompatible with `-target 11` on JDK 17. The
right way: `javac --release 11 -classpath android.jar`.

## What is still missing

The model (113 MB) is still fetched from a CDN on first launch. For the
app to be offline from the very first start it has to be placed into
`assets/vendor/`.
