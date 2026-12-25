// Sample documents for the tests that need a REAL file.
//
// 🔴 THEY USED TO BE PATHS ON ONE MACHINE, and the tests that needed
// them opened with `if (!(await Bun.file(path).exists())) return;`.
// Neither path existed any more, so the two checks that cover the
// whole multimodal half of the requirements — a PDF's page
// coordinates and OCR of an image — had been passing without
// asserting anything for an unknown length of time. A test that
// silently covers nothing is worse than a missing one: it is counted.
//
// They live in `test/assets/`, beside the tests that read them, and
// they are COMMITTED: 496 KB buys a suite that needs no network at
// all. The fetch below is what put them there in the first place and
// what repairs a deletion — on a clone it never runs. They come from
// the projects whose tools we use, so the expected text in each test
// is their authors' and not something this suite rendered to suit
// itself.
//
// ⚠️ A FAILED DOWNLOAD IS A FAILED TEST, deliberately. Falling back to
// "skip quietly" would restore exactly the hole this replaced.

import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';

const DIR = new URL('./assets/', import.meta.url).pathname;

interface Sample {
  file: string;
  url: string;
  /** What the file is, for the message when it cannot be had. */
  what: string;
}

export const SAMPLES = {
  /**
   * Three pages with a real text layer, from pdf.js's own test corpus.
   * A synthetic PDF does not test the parser — it tests the generator.
   */
  pdf: {
    file: 'basicapi.pdf',
    url: 'https://raw.githubusercontent.com/mozilla/pdf.js/master/test/pdfs/basicapi.pdf',
    what: 'a PDF with a text layer',
  },
  /** Tesseract's own OCR sample, so the expected text is not a guess. */
  image: {
    file: 'phototest.tif',
    url: 'https://raw.githubusercontent.com/tesseract-ocr/test/main/testing/phototest.tif',
    what: 'an image with text to recognise',
  },
  /** Eleven seconds of speech, from whisper.cpp's samples. */
  audio: {
    file: 'jfk.wav',
    url: 'https://github.com/ggerganov/whisper.cpp/raw/master/samples/jfk.wav',
    what: 'a recording to transcribe',
  },
} as const satisfies Record<string, Sample>;

/** The sample on disk, fetching it the first time. */
export async function sample(name: keyof typeof SAMPLES): Promise<string> {
  const { file, url, what } = SAMPLES[name];
  const path = join(DIR, file);
  if (await Bun.file(path).exists()) return path;

  await mkdir(DIR, { recursive: true });
  const res = await fetch(url).catch((e: unknown) => {
    throw new Error(`cannot fetch ${what} (${url}): ${(e as Error).message}`);
  });
  if (!res.ok) throw new Error(`cannot fetch ${what} (${url}): HTTP ${res.status}`);
  await Bun.write(path, res);
  return path;
}

/**
 * A deterministic embedder that counts the batches it was asked for.
 *
 * The count is the point: "nothing changed" has to be provable as
 * "nothing was embedded", and a report saying `added: 0` does not prove
 * that on its own — an indexer that re-embedded everything and then
 * noticed would report the same thing.
 */
export function stubEmbedder(dim = 8): { dim: number; calls: number; embed(t: string[]): Promise<Float32Array[]> } {
  return {
    dim,
    calls: 0,
    async embed(texts: string[]): Promise<Float32Array[]> {
      this.calls += 1;
      return texts.map((t) => {
        const v = new Float32Array(dim);
        for (let i = 0; i < t.length; i += 1) v[i % dim] = (v[i % dim] ?? 0) + t.charCodeAt(i) / 1000;
        return v;
      });
    },
  };
}
