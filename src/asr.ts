// Speech transcription through Transformers.js.
//
// A separate module, loaded lazily: the model costs ~24 s to load, and
// there is no reason to pay that while indexing text files.
//
// MEASURED (3.74 s of audio, Snapdragon 732G):
//   whisper-tiny  loading 24.3 s, recognition 5.7 s
//   whisper-base  loading 23.2 s, recognition 16.4 s = x4.4 real time
// An hour of video on base is ~4.5 hours. Hence tiny by default, and
// ASR itself is switched on by an explicit flag.
//
// Should speed be needed, the module can be swapped for whisper.cpp
// (55.5k stars) with no changes in the calling code: the transcribe()
// contract stays the same.

import { loadTransformers } from './runtime.ts';
import type { AsrSegment } from './extract.ts';

export interface AsrOptions {
  model?: string;
  /** Speech language; undefined means auto-detection. */
  language?: string;
  onProgress?: (note: string) => void;
}

let cached: { model: string; pipe: unknown } | null = null;

/**
 * Brings Transformers.js up in Node/Bun.
 *
 * The workarounds are the same as for the embedder (see
 * node/embedder.mjs) — they are needed because of musl and the absence
 * of a native onnxruntime:
 *  1. hide process.release before the import, otherwise the library
 *     picks the native build
 *  2. import by absolute path (the exports map forbids the subpath)
 *  3. numThreads=1 — ORT creates a worker through a blob: URL, which
 *     does not load
 *  4. wasmPaths as a file:// URL, otherwise ORT goes to a CDN for wasm
 */
async function loadPipeline(model: string, onProgress?: (n: string) => void) {
  if (cached && cached.model === model) return cached.pipe;

  // The musl workarounds live in src/runtime.ts. The whisper model is
  // fetched from a CDN on first use: there is no reason to embed it
  // into the binary — transcription is switched on by an explicit flag
  // anyway and takes minutes.
  const lib = await loadTransformers();
  (lib.env as Record<string, unknown>).allowRemoteModels = true;

  onProgress?.(`loading the whisper-${model} model`);
  const pipe = await (lib.pipeline as any)(
    'automatic-speech-recognition', `Xenova/whisper-${model}`, { quantized: true },
  );
  cached = { model, pipe };
  return pipe;
}

/**
 * Decodes the file into PCM float32 16 kHz mono — the format whisper
 * expects. A system ffmpeg is used: it is already there and handles
 * every container, including video, from which only the track is taken.
 */
async function decodeAudio(path: string): Promise<Float32Array> {
  // Without the check, a missing ffmpeg produced an ENOENT from deep
  // inside Bun.spawn — a message about a system call instead of
  // "install ffmpeg".
  const { missingTool } = await import('./tools.ts');
  const absent = missingTool('ffmpeg');
  if (absent) throw new Error(absent);

  const proc = Bun.spawn([
    'ffmpeg', '-v', 'error', '-i', path,
    '-f', 'f32le', '-ac', '1', '-ar', '16000', '-',
  ], { stdout: 'pipe', stderr: 'pipe' });

  const buf = Buffer.from(await new Response(proc.stdout).arrayBuffer());
  const code = await proc.exited;
  if (code !== 0 || buf.length === 0) {
    const err = await new Response(proc.stderr).text();
    throw new Error(`ffmpeg could not decode ${path}: ${err.slice(0, 200)}`);
  }
  return new Float32Array(buf.buffer, buf.byteOffset, Math.floor(buf.length / 4));
}

export async function transcribe(
  path: string, opts: AsrOptions = {},
): Promise<AsrSegment[]> {
  const { model = 'tiny', language, onProgress } = opts;
  const pipe = await loadPipeline(model, onProgress) as any;

  onProgress?.('decoding the audio');
  const audio = await decodeAudio(path);
  const seconds = audio.length / 16000;
  onProgress?.(`recognising ${seconds.toFixed(0)} s`);

  const out = await pipe(audio, {
    task: 'transcribe',
    ...(language ? { language } : {}),
    // Timecodes are mandatory: without them a citation from audio does
    // not say where to listen, and the transcript loses its point.
    return_timestamps: true,
    chunk_length_s: 30,
    stride_length_s: 5,
  });

  const chunks: Array<{ timestamp: [number, number | null]; text: string }> =
    out.chunks ?? [];

  if (chunks.length === 0) {
    const text = String(out.text ?? '').trim();
    return text ? [{ start: 0, end: seconds, text }] : [];
  }

  return chunks.map((c) => ({
    start: c.timestamp[0] ?? 0,
    // The last segment may have no end — we substitute the duration
    end: c.timestamp[1] ?? seconds,
    text: c.text,
  }));
}
