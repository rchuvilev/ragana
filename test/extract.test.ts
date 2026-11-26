import { test, expect } from 'bun:test';
import {
  kindOf, needsTranscript, transcriptPath, stamp,
  parseAnchors, anchorAt, extractToMarkdown,
} from '../src/extract.ts';
import { hasTool, missingTool, describeMissing, TOOLS } from '../src/tools.ts';

const REAL_PDF = '/var/minis/shared/Flights_AGP-RIX_25-26_Oct_2026.pdf';

test('classification by extension', () => {
  expect(kindOf('a.txt')).toBe('text');
  expect(kindOf('a.MD')).toBe('text');
  expect(kindOf('doc.pdf')).toBe('pdf');
  expect(kindOf('скан.JPEG')).toBe('image');
  expect(kindOf('запись.mp3')).toBe('audio');
  expect(kindOf('лекция.mkv')).toBe('video');
  expect(kindOf('archive.zip')).toBe('unsupported');
  expect(kindOf('noext')).toBe('unsupported');
});

test('only non-text files need a transcript', () => {
  expect(needsTranscript('a.txt')).toBe(false);
  expect(needsTranscript('a.pdf')).toBe(true);
  expect(needsTranscript('a.png')).toBe(true);
  expect(needsTranscript('a.mp4')).toBe(true);
  expect(needsTranscript('a.zip')).toBe(false);
});

test('the transcript path is next to the original', () => {
  expect(transcriptPath('docs/отчёт.pdf')).toBe('docs/отчёт.pdf.md');
  // the extension is preserved, otherwise report.pdf and report.docx would collide
  expect(transcriptPath('a/report.docx')).toBe('a/report.docx.md');
});

test('timecodes are formatted', () => {
  expect(stamp(0)).toBe('00:00.000');
  expect(stamp(65.5)).toBe('01:05.500');
  expect(stamp(3599.999)).toBe('59:59.999');
});

test('parsing page coordinates', () => {
  const md = '# file\n\n## [p. 1]\n\nFirst\n\n## [p. 7]\n\nSeventh\n';
  const a = parseAnchors(md);
  expect(a.length).toBe(2);
  expect(a[0]!.page).toBe(1);
  expect(a[1]!.page).toBe(7);
  expect(a[1]!.label).toBe('p. 7');
});

test('parsing timecode coordinates', () => {
  const md = '## [00:00.000–00:30.000]\n\nначало\n\n## [01:05.500–01:30.000]\n\nдалее\n';
  const a = parseAnchors(md);
  expect(a.length).toBe(2);
  expect(a[0]!.startSec).toBe(0);
  expect(a[0]!.endSec).toBe(30);
  expect(a[1]!.startSec).toBeCloseTo(65.5, 3);
  expect(a[1]!.label).toBe('01:05–01:30');
});

test('an anchor by offset', () => {
  const md = '## [p. 1]\n\nAAA\n\n## [p. 2]\n\nBBB\n';
  const a = parseAnchors(md);
  const posB = md.indexOf('BBB');
  expect(anchorAt(a, posB)!.page).toBe(2);
  const posA = md.indexOf('AAA');
  expect(anchorAt(a, posA)!.page).toBe(1);
});

test('🔴 an offset in the header belongs to the FIRST unit, not to \"nowhere\"', () => {
  // It used to return undefined, i.e. a citation from the header had no
  // coordinate. The header describes the whole file — that is page one.
  const md = '<!-- header -->\n# file\n\n- method: OCR\n\n## [p. 1]\n\ntext\n';
  const a = parseAnchors(md);
  expect(anchorAt(a, 5)!.page).toBe(1);
});

test('an empty MD does not break the parsing', () => {
  expect(parseAnchors('')).toEqual([]);
  expect(anchorAt([], 0)).toBeUndefined();
});

test('🟢 A REAL PDF: pages and coordinates', async () => {
  if (!(await Bun.file(REAL_PDF).exists())) return;
  const r = await extractToMarkdown(REAL_PDF);
  expect(r.units).toBe(2);
  expect(r.method).toContain('pdftotext');
  expect(r.warnings).toEqual([]);

  const a = parseAnchors(r.markdown);
  expect(a.map((x) => x.page)).toEqual([1, 2]);

  // the second page's text has to come AFTER its anchor
  const p2 = a[1]!;
  const tail = r.markdown.slice(p2.offset);
  expect(tail.length).toBeGreaterThan(100);
  // non-ASCII is preserved (ToUnicode does its job)
  expect(r.markdown).toContain('Málaga');
});

test('🟢 A REAL image: OCR of Cyrillic', async () => {
  const img = '/tmp/ocr-test.png';
  if (!(await Bun.file(img).exists())) return;
  const r = await extractToMarkdown(img, { ocrLanguages: 'rus' });
  expect(r.units).toBe(1);
  expect(r.markdown).toContain('Франшиза');
  expect(r.markdown).toContain('300');
  expect(parseAnchors(r.markdown)[0]!.page).toBe(1);
});

test('🔴 media without consent: an HONEST refusal with a time estimate', async () => {
  const wav = '/tmp/speech.wav';
  if (!(await Bun.file(wav).exists())) return;
  const r = await extractToMarkdown(wav, { media: 'skip' });
  expect(r.units).toBe(0);
  expect(r.markdown).toBe('');
  // Silently indexing an empty document would be worse than a refusal
  expect(r.warnings.length).toBe(1);
  expect(r.warnings[0]).toContain('--media');
  expect(r.warnings[0]).toMatch(/\d+ s of media/);
});

test('an unsupported format reports itself', async () => {
  const tmp = '/tmp/ragana-test.zip';
  await Bun.write(tmp, 'PK\x03\x04fake');
  const r = await extractToMarkdown(tmp);
  expect(r.units).toBe(0);
  expect(r.warnings[0]).toContain('is not supported');
});

test("🔴 the core's and the platform's format tables AGREE", async () => {
  // A guard against divergence: audio and video were once ONLY in
  // src/extract.ts, and the web version classified mp3 as 'unknown' —
  // instead of a clear "transcription is available in the desktop
  // version" the user saw "format not supported".
  //
  // The test lives in the Bun set and not in node:test: the latter
  // cannot import .ts ('Unknown file extension .ts').
  const { detect, formatInfo } = await import('../core/formats.mjs');
  const samples = [
    'a.txt', 'a.md', 'a.csv', 'a.html',
    'a.pdf',
    'a.png', 'a.jpg', 'a.webp', 'a.heic',
    'a.mp3', 'a.wav', 'a.flac',
    'a.mp4', 'a.mkv', 'a.webm',
  ];
  const mismatched: string[] = [];
  for (const name of samples) {
    const platform = kindOf(name);
    const core = formatInfo(detect(name, null)).kind;
    if (platform !== core) {
      mismatched.push(`${name}: platform=${platform} core=${core}`);
    }
  }
  expect(mismatched).toEqual([]);
});

// ---------- the external programs ----------

test('🔴 a missing program is reported together with the install command', () => {
  // A missing program used to look exactly like "no text found": the
  // calls go through .nothrow(), and a scan silently produced an empty
  // transcript.
  expect(describeMissing('tesseract', 'darwin'))
    .toContain('brew install tesseract tesseract-lang');
  expect(describeMissing('tesseract', 'linux'))
    .toContain('sudo apt install tesseract-ocr');
  expect(describeMissing('ffmpeg', 'win32')).toContain('scoop install ffmpeg');
  // the program's purpose is in the text too: otherwise it is unclear
  // what has been lost
  expect(describeMissing('pdftotext', 'linux')).toContain('PDF text layer');
  // an unknown name does not break the message
  expect(describeMissing('something', 'linux')).toContain('something');
});

test("a program's presence is determined by reality", () => {
  expect(hasTool('sh')).toBe(true);
  expect(missingTool('sh')).toBe(null);
  expect(hasTool('ragana-no-such-program')).toBe(false);
  expect(missingTool('ragana-no-such-program')).toMatch(/is not installed/);
});

test('🔴 the program list in the code and in the setup script has not drifted', async () => {
  // Two lists (src/tools.ts and tools/setup-tools.sh) are unavoidable:
  // the script has to work even if bun is broken. But once they drift
  // apart they would show "all present" while something is missing —
  const script = await Bun.file(
    new URL('../tools/setup-tools.sh', import.meta.url).pathname,
  ).text();
  for (const name of TOOLS) {
    expect(script).toContain(`"${name}:`);
  }
});
