# The web layer

One build runs in three environments:

| environment | how |
|---|---|
| browser | `python3 -m http.server`, open `web/index.html` |
| Android WebView | a virtual origin + `shouldInterceptRequest` (see `android/`) |
| Chrome extension | an extension page, `web_accessible_resources` |

## Why not file://

`file://` gives an opaque origin: **IndexedDB does not work** and module
workers do not load. Hence the virtual origin in the Android wrapper.

## Differences from the Node layer

Only one: PDF decompression — `DecompressionStream('deflate')` instead
of `node:zlib`. Verified on a real file: both paths give **the same 4354
characters, byte for byte**.

`numThreads` is set by the core count here (in Node it had to be 1,
because ORT creates its worker through `blob:` and Node does not load
that).
