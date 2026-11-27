// Transcribing any file into Markdown WITH COORDINATES.
//
// A coordinate is not decoration: it is what lets a citation point at a
// place in the original. For PDFs and images that is a page, for audio
// and video a timecode. The MD file is placed next to the original and
// refreshed when it changes; embedding works on the MD, not on the
// binary file.
//
// MEASURED on this device (see docs/REQUIREMENTS.md):
//   tesseract 5.5.0, 66 languages — "Франшиза составляет 300 евро"
//     character for character, rus+eng+deu on a single image. Fractions
//     of a second per page.
//   pdftotext -layout — pages separated by \f, 2 pages correctly.
//   whisper-tiny — 24 s loading + 5.7 s for 3.7 s of audio
//   whisper-base — 16.4 s for the same 3.7 s = x4.4 real time
// Hence: OCR is always on, ASR only with explicit consent.

import { $ } from 'bun';
import { basename, extname, join } from 'node:path';
import { realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { missingTool, missingAnyTool } from './tools.ts';

/**
 * A path in the form tesseract understands.
 *
 * 🔴 LEPTONICA (THE LIBRARY INSIDE TESSERACT) REWRITES PATHS THAT START
 * WITH `/tmp`: it treats them as "its own" temporary directory and maps
 * them onto the system one. On macOS that is `/var/folders/.../T/`, so
 * the file ends up not found:
 *
 *   Error in fopenReadStream: failed to open locally with tail scan.png
 *   Leptonica Error in findFileFormat: image file not found: /tmp/scan.png
 *
 * Meanwhile THE SAME file at `/private/tmp/scan.png` is read without
 * complaint. Hence the rule: tesseract only ever gets the real path.
 * On Linux realpath changes nothing, and the rewrite is harmless there.
 */
async function ocrPath(path: string): Promise<string> {
  return realpath(path).catch(() => path);
}

/** What to do with media: transcription is expensive, the user decides. */
export type MediaPolicy = 'skip' | 'transcribe';

/**
 * Image recognition engine.
 *
 * MEASURED, and that is what shaped the cascade:
 *   | task                    | tesseract        | Florence-2        |
 *   |-------------------------|------------------|-------------------|
 *   | Russian text            | exact, 0.6 s     | garbage, 91.7 s   |
 *   | English text            | exact, 0.6 s     | with errors, 86 s |
 *   | table (87 blocks)       | flat text        | blocks+coords, 176 s |
 *   | image WITHOUT text      | EMPTY            | a sensible description |
 *
 * Florence-2 loses as an OCR in ANY language: it read "Deductible is
 * 300 euro per claim" as "Deutscible is 30 euro per chaim". So its only
 * niche is DESCRIBING images, where tesseract is powerless.
 *
 *   tesseract — always, for all text, 66 languages
 *   florence  — forced, for experiments and tables
 *   auto      — tesseract, plus a DESCRIPTION from Florence-2 where
 *               tesseract found nothing (recommended)
 */
export type OcrEngine = 'tesseract' | 'florence' | 'auto';

export interface ExtractOptions {
  /** OCR languages, e.g. 'rus+eng'. */
  ocrLanguages?: string;
  /** What to recognise images with. */
  ocrEngine?: OcrEngine;
  /** Whether to process audio and video. */
  media?: MediaPolicy;
  /** ASR model. tiny is faster, base more accurate. */
  asrModel?: 'tiny' | 'base' | 'small';
  /** Where to report progress. */
  onProgress?: (note: string) => void;
}

export interface ExtractResult {
  /** The finished Markdown with coordinates. */
  markdown: string;
  /** How it was transcribed — goes into the MD header. */
  method: string;
  /** How many coordinate units came out (pages or segments). */
  units: number;
  /** Warnings the user has to see. */
  warnings: string[];
}

/** Groups by the way they are transcribed. */
export type Kind = 'text' | 'pdf' | 'image' | 'audio' | 'video' | 'unsupported';

const EXT_KIND: Record<string, Kind> = {
  // text is read as it is
  txt: 'text', md: 'text', markdown: 'text', csv: 'text', tsv: 'text',
  json: 'text', xml: 'text', yaml: 'text', yml: 'text', ini: 'text',
  html: 'text', htm: 'text', rst: 'text', org: 'text', tex: 'text',
  log: 'text', srt: 'text', vtt: 'text',
  // PDF: the text layer first, OCR page by page when there is none
  pdf: 'pdf',
  // images
  png: 'image', jpg: 'image', jpeg: 'image', gif: 'image', bmp: 'image',
  webp: 'image', tif: 'image', tiff: 'image', heic: 'image', heif: 'image',
  avif: 'image', pbm: 'image', pgm: 'image', ppm: 'image',
  // audio
  mp3: 'audio', wav: 'audio', m4a: 'audio', flac: 'audio', ogg: 'audio',
  opus: 'audio', aac: 'audio', wma: 'audio', aiff: 'audio',
  // video
  mp4: 'video', mkv: 'video', mov: 'video', avi: 'video', webm: 'video',
  m4v: 'video', wmv: 'video', flv: 'video', mpg: 'video', mpeg: 'video',
};

export function kindOf(path: string): Kind {
  const ext = extname(path).slice(1).toLowerCase();
  return EXT_KIND[ext] ?? 'unsupported';
}

/** Whether an MD transcript is needed (text does not need one). */
export function needsTranscript(path: string): boolean {
  const k = kindOf(path);
  return k !== 'text' && k !== 'unsupported';
}

/** Path of the MD file next to the original: document.pdf -> document.pdf.md */
export function transcriptPath(path: string): string {
  return `${path}.md`;
}

function header(src: string, method: string, extra: string[] = []): string {
  const lines = [
    `<!-- ragana transcript -->`,
    `# ${basename(src)}`,
    '',
    `- source: \`${src}\``,
    `- method: ${method}`,
    ...extra.map((e) => `- ${e}`),
    '',
  ];
  return lines.join('\n');
}

/** Seconds -> MM:SS.mmm for timecodes. */
export function stamp(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  const ms = Math.round((sec - Math.floor(sec)) * 1000);
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(ms).padStart(3, '0')}`;
}

// ---------- PDF ----------

/**
 * The PDF text layer, page by page.
 * pdftotext separates pages with \f (form feed) — that is what the
 * numbering is built on. Verified: 2 pages, 4151 + 2508 characters.
 */
async function pdfTextLayer(path: string): Promise<string[]> {
  const out = await $`pdftotext -layout ${path} -`.quiet().nothrow();
  if (out.exitCode !== 0) return [];
  return out.stdout.toString('utf8').split('\f');
}

/** PDF pages as images -> OCR. For scans with no text layer. */
async function pdfOcr(
  path: string, langs: string, onProgress?: (n: string) => void,
): Promise<string[]> {
  // tmpdir(), not '/tmp': see ocrPath — out of a directory with that
  // name tesseract would not read a single rendered page.
  const base = await ocrPath(tmpdir());
  const tmp = join(base, `ragana-ocr-${Date.now()}`);
  await $`mkdir -p ${tmp}`.quiet().nothrow();
  try {
    // 200 dpi is a compromise: lower loses small type, higher costs time
    await $`pdftoppm -r 200 -png ${path} ${tmp}/p`.quiet().nothrow();
    const listed = await $`ls ${tmp}`.quiet().nothrow();
    const files = listed.stdout.toString('utf8').trim().split('\n')
      .filter((f) => f.endsWith('.png')).sort();
    const pages: string[] = [];
    for (let i = 0; i < files.length; i++) {
      onProgress?.(`OCR of page ${i + 1}/${files.length}`);
      const r = await $`tesseract ${join(tmp, files[i]!)} stdout -l ${langs}`
        .quiet().nothrow();
      pages.push(r.exitCode === 0 ? r.stdout.toString('utf8') : '');
    }
    return pages;
  } finally {
    await $`rm -rf ${tmp}`.quiet().nothrow();
  }
}

/**
 * Recognition with automatic language narrowing.
 *
 * 🔴 THE LANGUAGE SET DECIDES THE QUALITY. Measured on one image with
 * the English text "Deductible is 300 euro per claim":
 *   -l eng      "Deductible is 300 euro per claim"   exact
 *   -l rus+eng  "Deductible 15 300 еиго рег claim"   Latin replaced
 *   -l rus      "РедисНЫе 15 300 еиго рег с/айт"     garbage
 * That is, an extra language in the set is WORSE than its absence:
 * tesseract substitutes similarly shaped letters of the other alphabet.
 *
 * Hence two passes: first a broad set — to find out which script is on
 * the image — then a narrow one for accuracy. The second pass costs the
 * same ~0.6 s, which is acceptable against Florence-2's 96 s.
 */
async function ocrAdaptive(
  path: string, requested: string,
): Promise<{ text: string; langs: string }> {
  path = await ocrPath(path);
  const first = await $`tesseract ${path} stdout -l ${requested}`.quiet().nothrow();
  const firstText = first.exitCode === 0 ? first.stdout.toString('utf8').trim() : '';

  // When a single language is requested the user knows what they are doing
  if (!requested.includes('+') || firstText.length < 10) {
    return { text: firstText, langs: requested };
  }

  const { tesseractLangs } = await import('./lang.ts');
  const narrowed = tesseractLangs(firstText, requested);
  if (narrowed === requested) return { text: firstText, langs: requested };

  const second = await $`tesseract ${path} stdout -l ${narrowed}`.quiet().nothrow();
  const secondText = second.exitCode === 0 ? second.stdout.toString('utf8').trim() : '';

  // The second result is taken only when it is not shorter: narrowing
  // the set could have cut off a needed language, and then it is better
  // to fall back to the broad one.
  return secondText.length >= firstText.length * 0.8
    ? { text: secondText, langs: narrowed }
    : { text: firstText, langs: requested };
}

// ---------- media ----------

/** Duration in seconds, 0 when unknown. */
async function durationOf(path: string): Promise<number> {
  const r = await $`ffprobe -v error -show_entries format=duration -of csv=p=0 ${path}`
    .quiet().nothrow();
  if (r.exitCode !== 0) return 0;
  return Number.parseFloat(r.stdout.toString('utf8').trim()) || 0;
}

export interface AsrSegment {
  start: number;
  end: number;
  text: string;
}

/**
 * Speech transcription. Moved into a separate module and loaded lazily:
 * loading the model costs ~24 s, and there is no reason to pay that
 * while indexing text files.
 */
async function transcribeMedia(
  path: string, model: string, onProgress?: (n: string) => void,
): Promise<AsrSegment[]> {
  const { transcribe } = await import('./asr.ts');
  return transcribe(path, { model, onProgress });
}

// ---------- entry point ----------

export async function extractToMarkdown(
  path: string, opts: ExtractOptions = {},
): Promise<ExtractResult> {
  const {
    ocrLanguages = 'rus+eng',
    ocrEngine = 'auto',
    media = 'skip',
    asrModel = 'tiny',
    onProgress,
  } = opts;
  const warnings: string[] = [];
  const kind = kindOf(path);

  if (kind === 'text') {
    const text = await Bun.file(path).text();
    return { markdown: text, method: 'as is', units: 1, warnings };
  }

  if (kind === 'pdf') {
    const noPdftotext = missingTool('pdftotext');
    if (noPdftotext) warnings.push(noPdftotext);

    let pages = await pdfTextLayer(path);
    let method = 'pdftotext (text layer)';

    // An empty text layer means a scan. Judged BY CONTENT, not by the
    // exit code: pdftotext happily returns emptiness for scans.
    const chars = pages.join('').trim().length;
    if (chars < 40 * Math.max(1, pages.length)) {
      // Without the programs there will be no recognition, and that has
      // to be said BEFORE the work: otherwise the refusal looks like
      // "there is no text in this document".
      const noOcr = missingAnyTool('pdftoppm', 'tesseract');
      if (noOcr) {
        warnings.push(`looks like a scan, recognition needed: ${noOcr}`);
      } else {
        onProgress?.('no text layer, switching on OCR');
        const ocr = await pdfOcr(path, ocrLanguages, onProgress);
        if (ocr.join('').trim().length > chars) {
          pages = ocr;
          method = `OCR tesseract (${ocrLanguages})`;
        } else if (chars === 0) {
          warnings.push('neither a text layer nor recognisable text');
        }
      }
    }

    const body = pages
      .map((p, i) => ({ n: i + 1, t: p.trim() }))
      .filter((p) => p.t.length > 0)
      .map((p) => `## [p. ${p.n}]\n\n${p.t}`)
      .join('\n\n');

    const units = pages.filter((p) => p.trim().length > 0).length;
    return {
      markdown: header(path, method, [`pages: ${units}`]) + body + '\n',
      method, units, warnings,
    };
  }

  if (kind === 'image') {
    let text = '';
    let method = '';

    if (ocrEngine !== 'florence') {
      const noTesseract = missingTool('tesseract');
      if (noTesseract) {
        // Florence-2 below will still describe the image, so this is a
        // warning and not a refusal: the text is not recognised, but
        // the file does not drop out of the index entirely.
        warnings.push(noTesseract);
      } else {
        const res = await ocrAdaptive(path, ocrLanguages);
        text = res.text;
        method = `OCR tesseract (${res.langs})`;
      }
    }

    // Florence-2 is called ONLY for a description and only when
    // tesseract found nothing. Letting it recognise text makes no
    // sense: measurement showed errors even in English at 140 times the
    // latency. An image without text, though, it describes sensibly —
    // and such a file stops silently dropping out of the index.
    const { florenceDecision } = await import('./lang.ts');
    const needFlorence = ocrEngine === 'florence'
      || (ocrEngine === 'auto' && florenceDecision(text) === 'caption');

    if (needFlorence) {
      try {
        // Checked BEFORE the import: the model's files are pulled in by
        // a static `with { type: 'file' }` import inside vision.ts, so
        // when they are absent the failure is "Cannot find module
        // …onnx" — a message about a module where the cause is a
        // 275 MB optional download nobody made.
        const { assetReady } = await import('./setup.ts');
        if (!(await assetReady('florence-2-base'))) {
          throw new Error(
            'florence-2-base is not installed (optional, 275 MB): '
            + 'sh tools/setup-model.sh',
          );
        }
        const { runVision } = await import('./vision.ts');
        // In forced mode we try OCR as well, otherwise only a description
        const ocr = ocrEngine === 'florence'
          ? await runVision(path, 'ocr', onProgress)
          : null;
        const caption = await runVision(path, 'caption_long', onProgress);
        const parts = [ocr?.text.trim(), caption.text.trim()].filter(Boolean);
        const combined = parts.join('\n\n');
        if (combined.length > text.length) {
          // A description is labelled explicitly: this is NOT text from
          // the image but a retelling of its content, and the user has
          // to see the difference.
          text = ocr?.text.trim()
            ? combined
            : `[image description] ${combined}`;
          method = ocr ? 'Florence-2 (text + description)' : 'Florence-2 (description)';
        }
      } catch (e) {
        warnings.push(`Florence-2 unavailable: ${(e as Error).message.slice(0, 80)}`);
      }
    }

    if (text.length === 0) warnings.push('neither text nor a description found in the image');
    // For a single image the coordinate is "p. 1": one format shared
    // with PDFs lets both be cited the same way.
    return {
      markdown: header(path, method || 'none') + `## [p. 1]\n\n${text}\n`,
      method: method || 'none', units: text.length > 0 ? 1 : 0, warnings,
    };
  }

  if (kind === 'audio' || kind === 'video') {
    // ffprobe is checked alongside ffmpeg: without it the duration
    // silently becomes zero, and the expected-time message lies.
    const noMedia = missingAnyTool('ffprobe', 'ffmpeg');
    if (noMedia && media !== 'skip') {
      warnings.push(noMedia);
      return { markdown: '', method: 'skipped', units: 0, warnings };
    }

    const dur = await durationOf(path);
    if (media === 'skip') {
      // An honest refusal instead of silently indexing an empty document.
      warnings.push(
        `transcription skipped (${dur.toFixed(0)} s of media; ` +
        `expected time ~${(dur * 4.4 / 60).toFixed(0)} min). ` +
        `Enable it with --media`,
      );
      return { markdown: '', method: 'skipped', units: 0, warnings };
    }

    onProgress?.(
      `transcribing ${dur.toFixed(0)} s, expect ~${(dur * 4.4 / 60).toFixed(1)} min`,
    );
    const segs = await transcribeMedia(path, asrModel, onProgress);
    const body = segs
      .filter((s) => s.text.trim().length > 0)
      .map((s) => `## [${stamp(s.start)}–${stamp(s.end)}]\n\n${s.text.trim()}`)
      .join('\n\n');
    if (segs.length === 0) warnings.push('no speech recognised');
    const method = `whisper-${asrModel}`;
    return {
      markdown: header(path, method, [
        `duration: ${dur.toFixed(1)} s`,
        `segments: ${segs.length}`,
      ]) + body + '\n',
      method, units: segs.length, warnings,
    };
  }

  warnings.push(`the ${extname(path) || '(no extension)'} format is not supported`);
  return { markdown: '', method: 'none', units: 0, warnings };
}

/**
 * Parses the coordinates back out of the MD.
 * Needed so a citation knows its page or timecode: the chunker sees
 * only text, while the binding lives in the headings.
 */
export interface Anchor {
  /** Offset in the MD from which this coordinate applies. */
  offset: number;
  page?: number;
  startSec?: number;
  endSec?: number;
  label: string;
}

export function parseAnchors(markdown: string): Anchor[] {
  const anchors: Anchor[] = [];
  const re = /^## \[(?:p\. (\d+)|(\d\d):(\d\d)\.(\d{3})–(\d\d):(\d\d)\.(\d{3}))\]$/gm;
  let m: RegExpExecArray | null;
  while ((m = re.exec(markdown)) !== null) {
    const offset = m.index + m[0].length + 1;
    if (m[1] !== undefined) {
      anchors.push({ offset, page: Number(m[1]), label: `p. ${m[1]}` });
    } else {
      const start = Number(m[2]) * 60 + Number(m[3]) + Number(m[4]) / 1000;
      const end = Number(m[5]) * 60 + Number(m[6]) + Number(m[7]) / 1000;
      anchors.push({
        offset, startSec: start, endSec: end,
        label: `${m[2]}:${m[3]}–${m[5]}:${m[6]}`,
      });
    }
  }
  return anchors;
}

/**
 * The coordinate for a given offset in the MD.
 *
 * Offsets INSIDE THE HEADER (before the first anchor) belong to the
 * first unit: the header describes the whole file, and a citation from
 * there is a citation from the first page, not "no coordinate".
 * Returning undefined here would mean a citation with nothing to
 * attach it to.
 */
export function anchorAt(anchors: Anchor[], offset: number): Anchor | undefined {
  if (anchors.length === 0) return undefined;
  let found: Anchor | undefined;
  for (const a of anchors) {
    if (a.offset <= offset) found = a;
    else break;
  }
  return found ?? anchors[0];
}
