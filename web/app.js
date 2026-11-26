// ragana's web layer. One and the same build works:
//   - in an Android WebView (through a virtual origin, see android/)
//   - as a Chrome extension page
//   - in an ordinary browser
//
// Hence there is not a single Node API call here, and the storage is
// IndexedDB, the only one available the same way in all three
// environments.

import { Engine } from '../core/engine.mjs';
import { VectorStore } from '../core/vector.mjs';
import { hashBytes, entry } from '../core/snapshot.mjs';
import { detect, isSupported, parserVersionFor, formatInfo } from '../core/formats.mjs';
import { sourceLabel } from '../core/cite.mjs';
import { mountSearch } from './ui.js';
import { Store } from '../core/store.mjs';

const $ = (id) => /** @type {any} */ (document.getElementById(id));

const ui = {
  setup: $('setup'), status: $('status'), ask: $('ask'), results: $('results'),
  pick: $('btn-pick'), folder: $('btn-folder'), files: $('btn-files'),
  fileInput: $('file-input'), fallbackNote: $('fallback-note'),
  index: $('btn-index'), reset: $('btn-reset'),
  indexTop: $('btn-index-top'), resetTop: $('btn-reset-top'),
  searchRoot: $('search-root'),
  statFiles: $('stat-files'), statChunks: $('stat-chunks'), statDir: $('stat-dir'),
  progress: $('progress'), bar: $('bar'), progressText: $('progress-text'),
  diff: $('diff'), toast: $('toast'),
};

/** @type {{engine: Engine|null, store: Store|null, dirHandle: any, root: string, files: Map<string, any>}} */
const state = { engine: null, store: null, dirHandle: null, root: '', files: new Map() };

let toastTimer = 0;
/** @param {string} msg @param {boolean} [isErr] */
function toast(msg, isErr = false) {
  ui.toast.textContent = msg;
  ui.toast.classList.toggle('err', isErr);
  ui.toast.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => ui.toast.classList.add('hidden'), 3200);
}

// ---------- the embedder ----------

/**
 * Loads Transformers.js from a CDN on first use.
 * In the WebView and the extension it is bundled locally — see
 * android/assets.
 * @returns {Promise<import('../core/engine.mjs').Embedder>}
 */
async function loadEmbedder() {
  ui.progressText.textContent = 'loading the model (once, ~113 MB)...';
  ui.progress.classList.remove('hidden');
  // In the APK the library lives in assets (offline), in the browser it comes from a CDN.
  const { pipeline, env } = await import(
    hasNative()
      ? './vendor/transformers.js'
      : 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@4.3.2'
  );
  env.allowLocalModels = false;
  // In the browser workers do work, and numThreads gives a real
  // speed-up — unlike Node, where it had to be set to 1 (blob: does not
  // load).
  env.backends.onnx.wasm.numThreads = Math.min(4, navigator.hardwareConcurrency || 2);

  const extractor = await pipeline(
    'feature-extraction', 'Xenova/multilingual-e5-small', { quantized: true },
  );
  ui.progress.classList.add('hidden');

  return {
    dim: 384,
    async embed(texts) {
      if (texts.length === 0) return [];
      const out = await extractor(texts, { pooling: 'mean', normalize: true });
      const dim = out.dims[out.dims.length - 1] ?? 384;
      /** @type {Float32Array[]} */
      const vecs = [];
      for (let i = 0; i < texts.length; i++) {
        vecs.push(Float32Array.from(out.data.slice(i * dim, (i + 1) * dim)));
      }
      return vecs;
    },
  };
}

// ---------- file access ----------

/**
 * Walking a directory through the File System Access API.
 * @param {any} dirHandle
 * @param {string} [prefix]
 * @returns {Promise<Map<string, {file: File, path: string}>>}
 */
async function walkDir(dirHandle, prefix = '') {
  /** @type {Map<string, {file: File, path: string}>} */
  const out = new Map();
  for await (const [name, handle] of dirHandle.entries()) {
    if (name.startsWith('.')) continue;
    const path = prefix ? `${prefix}/${name}` : name;
    if (handle.kind === 'directory') {
      if (['node_modules', 'build', 'dist'].includes(name)) continue;
      for (const [k, v] of await walkDir(handle, path)) out.set(k, v);
    } else {
      out.set(path, { file: await handle.getFile(), path });
    }
  }
  return out;
}

/**
 * Builds a filesystem snapshot from a list of files.
 * @param {Map<string, {file: File, path: string}>} found
 */
async function buildSnapshot(found) {
  /** @type {Map<string, any>} */
  const files = new Map();
  /** @type {Array<{path: string, why: string}>} */
  const skipped = [];

  for (const [path, { file }] of found) {
    if (file.size === 0) { skipped.push({ path, why: 'empty' }); continue; }
    if (file.size > 64 * 1024 * 1024) { skipped.push({ path, why: 'larger than 64 MB' }); continue; }

    const head = new Uint8Array(await file.slice(0, 64).arrayBuffer());
    const format = detect(path, head);
    if (!isSupported(format)) { skipped.push({ path, why: `${format} format` }); continue; }

    const bytes = new Uint8Array(await file.arrayBuffer());
    const hash = await hashBytes(crypto.subtle, bytes);
    const e = entry(path, hash, file.size, Math.floor(file.lastModified));
    e.format = format;
    e.parserVersion = parserVersionFor(format);
    files.set(path, e);
  }
  return { files, skipped };
}

/**
 * @param {Map<string, {file: File, path: string}>} found
 * @returns {(path: string) => Promise<string>}
 */
function makeReader(found) {
  return async (path) => {
    const rec = found.get(path);
    if (!rec) throw new Error(`the file vanished: ${path}`);
    const bytes = new Uint8Array(await rec.file.arrayBuffer());
    const format = detect(path, bytes.subarray(0, 64));
    const info = formatInfo(format);
    if (info.kind === 'text') return new TextDecoder('utf-8').decode(bytes);
    if (info.kind === 'pdf') {
      const { extractPdfText, looksEmpty } = await import('./pdf-web.js');
      // 🔴 AWAIT IS MANDATORY: the browser extraction is asynchronous
      // (DecompressionStream), and without await a Promise landed in
      // text. String(Promise) = '[object Promise]' — exactly 15
      // characters, which is below the looksEmpty threshold, so EVERY
      // PDF was rejected as "a scan with no text layer". The failure
      // was silent: the message sounded plausible, and the defect
      // looked like a limitation of the format.
      const text = await extractPdfText(bytes);
      if (looksEmpty(text)) {
        throw new Error(
          `${path}: the PDF has no text layer (it looks like a scan). `
          + `Image recognition is available in the desktop version.`,
        );
      }
      return text;
    }

    if (info.kind === 'image') {
      // There is nothing to recognise text on an image with in the
      // browser: tesseract is a system utility, and tesseract.js would
      // pull in 5 MB of WASM plus language models of 2-15 MB each. We
      // refuse HONESTLY, saying where it does work, instead of
      // silently skipping.
      throw new Error(
        `${path}: text recognition in images is available only `
        + `in the desktop version (tesseract is required)`,
      );
    }

    if (info.kind === 'audio' || info.kind === 'video') {
      throw new Error(
        `${path}: audio and video transcription is available only in the `
        + `desktop version (ffmpeg is required)`,
      );
    }

    throw new Error(`${path}: the ${format} format is not supported`);
  };
}

// ---------- persistence ----------

async function persist() {
  if (!state.store || !state.engine) return;
  const e = state.engine;
  await state.store.saveVectors(e.vectors.serialize());
  await state.store.putChunks([...e.chunks.values()]);
  for (const f of e.files.values()) await state.store.putFile(f);
}

async function restore() {
  if (!state.store || !state.engine) return false;
  const e = state.engine;
  const files = await state.store.allFiles();
  if (files.size === 0) return false;
  for (const [p, f] of files) e.files.set(p, f);
  const v = await state.store.loadVectors();
  if (v) e.vectors = VectorStore.deserialize(v);
  for (const id of e.vectors.ids) {
    const [chunk] = await state.store.getChunks([id]);
    if (chunk) {
      e.chunks.set(chunk.id, chunk);
      e.bm25.add(chunk.id, chunk.text);
    }
  }
  return true;
}

// ---------- search history ----------

/**
 * Writing the history into IndexedDB.
 *
 * In the binary the history is written as files into searches/, but in
 * the browser folder access is granted READ-ONLY
 * (showDirectoryPicker mode:'read'), and writing next to the documents
 * is impossible without a separate permission. localStorage is not
 * suitable: a ~5 MB limit and strings only, while citations can be
 * long.
 *
 * The format matches the file one: { "<prompt>": { "<path>": "<text>" } }
 * — so the history can be exported and compared with the binary's.
 */
async function saveSearchHistory(prompt, citations) {
  if (!state.store) return;
  const now = new Date();
  const p = (n, w = 2) => String(n).padStart(w, '0');
  const ts = [
    `${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}`,
    `${p(now.getHours())}-${p(now.getMinutes())}-${p(now.getSeconds())}`,
    p(now.getMilliseconds(), 3),
  ].join('---');

  const byPath = {};
  for (const c of citations) {
    const key = sourceLabel(c.chunk);
    // Several chunks of one file are joined, preserving the ranking
    // order, otherwise part of the results would be lost
    byPath[key] = byPath[key] ? `${byPath[key]}\n\n---\n\n${c.chunk.text}` : c.chunk.text;
  }

  try {
    await state.store.setMeta(`search:${ts}`, { [prompt]: byPath });
  } catch (e) {
    // The history is an auxiliary thing: its failure must not break search
    console.warn('history not saved:', e);
  }
}

/** Exporting the history: for comparison with the binary and for analysis. */
async function exportHistory() {
  if (!state.store) return [];
  return state.store.listMeta('search:');
}

// ---------- the interface ----------

/**
 * Enables the header buttons.
 *
 * They are disabled until the engine exists: pressing "index" with no
 * folder chosen makes no sense, and a disabled button explains that
 * better than an error message after the click.
 */
function syncTopButtons() {
  const ready = state.engine !== null;
  ui.indexTop.disabled = !ready;
  ui.resetTop.disabled = !ready;
}

function refreshStats() {
  const e = state.engine;
  if (!e) return;
  ui.statFiles.textContent = String(e.fileCount);
  ui.statChunks.textContent = String(e.chunkCount);
  ui.statDir.textContent = state.root;
  ui.status.classList.remove('hidden');
  // The search panel appears only when there is something to search
  ui.searchRoot.classList.toggle('hidden', e.chunkCount === 0);
  ui.setup.classList.add('hidden');
  syncTopButtons();
  mountSearchOnce();
}

/** React is mounted once: a second createRoot on the same node is an error. */
let searchUi = null;
function mountSearchOnce() {
  if (searchUi) return;
  searchUi = mountSearch(ui.searchRoot, {
    async onSearch(query, opts) {
      const e = state.engine;
      if (!e) throw new Error('the engine is not ready');
      return e.search(query, {
        k: 5,
        expand: opts.expand,
        mode: opts.mode,
      }).then(async (r) => {
        await saveSearchHistory(query, r.citations);
        return r;
      });
    },
  });
}




// ---------- actions ----------

/** Whether the Android bridge is present (the APK build). */
const hasNative = () => typeof (/** @type {any} */ (window).Native) !== 'undefined';

/**
 * Files from Android SAF. A WebView has no File System Access API, so
 * the tree is walked natively and the contents arrive as base64 through
 * the bridge — Android's JS interface cannot pass binary data.
 * @returns {Promise<Map<string, {file: File, path: string}>>}
 */
async function nativeFiles() {
  const N = /** @type {any} */ (window).Native;
  /** @type {Array<{path: string, size: number, mtime: number, uri: string}>} */
  const list = JSON.parse(N.listFiles());
  /** @type {Map<string, {file: File, path: string}>} */
  const out = new Map();
  for (const it of list) {
    const b64 = N.readFile(it.uri);
    if (!b64) continue;
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const file = new File([bytes], it.path.split('/').pop() ?? it.path, {
      lastModified: it.mtime,
    });
    out.set(it.path, { file, path: it.path });
  }
  return out;
}

async function pickFolder() {
  if (hasNative()) {
    /** @type {any} */ (window).Native.pickFolder();
    return; // continued in window.__onFolderPicked
  }
  if (!('showDirectoryPicker' in window)) {
    ui.fallbackNote.classList.remove('hidden');
    toast('Choosing a folder is unavailable — add files instead', true);
    return;
  }
  try {
    state.dirHandle = await /** @type {any} */ (window).showDirectoryPicker({ mode: 'read' });
  } catch {
    return; // the user cancelled
  }
  state.root = state.dirHandle.name;
  await initEngine();
  toast(`folder: ${state.root}`);
  await runIndex();
}

async function initEngine() {
  if (state.engine) return;
  const embedder = await loadEmbedder();
  state.engine = new Engine({ embedder });
  state.store = await Store.open(indexedDB);
  await restore();
  refreshStats();
}

async function runIndex() {
  const e = state.engine;
  if (!e) { toast('choose a folder first', true); return; }

  ui.index.disabled = true;
  ui.progress.classList.remove('hidden');
  try {
    const found = hasNative()
      ? await nativeFiles()
      : state.dirHandle
        ? await walkDir(state.dirHandle)
        : state.files;
    const { files, skipped } = await buildSnapshot(found);

    const res = await e.sync(files, makeReader(found), (p) => {
      const pct = p.total ? Math.round((p.done / p.total) * 100) : 0;
      ui.bar.style.width = `${pct}%`;
      const name = p.file ? p.file.split('/').pop() : '';
      ui.progressText.textContent =
        p.phase === 'embed' ? `${name}: ${p.done}/${p.total}` :
        p.phase === 'read' ? `reading ${name}` : 'done';
    });

    await persist();
    refreshStats();
    ui.diff.textContent = res.summary +
      (skipped.length ? ` · skipped ${skipped.length}` : '');
    toast('index updated');
  } catch (err) {
    toast(String(
async function runReset() {
  if (!state.store) return;
  await state.store.clear();
  state.engine = null;
  state.files.clear();
  searchUi?.clear();
  ui.diff.textContent = '';
  ui.status.classList.add('hidden');
  ui.searchRoot.classList.add('hidden');
  ui.setup.classList.remove('hidden');
  syncTopButtons();
  toast('index reset');
}

// ---------- events ----------

ui.pick.addEventListener('click', pickFolder);
ui.folder.addEventListener('click', pickFolder);
ui.index.addEventListener('click', runIndex);
ui.reset.addEventListener('click', runReset);
// The same actions from the header: available without scrolling the page
ui.indexTop.addEventListener('click', runIndex);
ui.resetTop.addEventListener('click', runReset);
ui.files.addEventListener('click', () => ui.fileInput.click());
ui.fileInput.addEventListener('change', async () => {
  const list = /** @type {FileList} */ (ui.fileInput.files);
  state.files = new Map(
    [...list].map((f) => [f.name, { file: f, path: f.name }]),
  );
  state.root = `${list.length} files`;
  await initEngine();
  await runIndex();
});

// Called from MainActivity after a folder is chosen in the system SAF
/** @type {any} */ (window).__onFolderPicked = async () => {
  state.root = 'the chosen folder';
  await initEngine();
  await runIndex();
};

// The hardware Back button: true = we closed something, false = we exit
/** @type {any} */ (window).__onBack = () => {
  if (ui.results.innerHTML !== '') {
    ui.results.innerHTML = '';
    ui.q.value = '';
    return true;
  }
  return false;
};

if (!('showDirectoryPicker' in window) && !hasNative()) {
  ui.fallbackNote.classList.remove('hidden');
}
