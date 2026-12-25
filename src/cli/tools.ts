// External programs without which some formats cannot be read.
//
// 🔴 WHY AN EXPLICIT CHECK. Every call goes through `.nothrow()`, so a
// MISSING program looked exactly like "no text found": a scan silently
// produced an empty transcript, an image an empty OCR. Telling "no
// tesseract" from "nothing to recognise in this picture" was impossible,
// even though the cure is a single install command.
//
// The programs are NOT embedded into the binary: tesseract with its
// languages weighs hundreds of megabytes and exists as a package on
// every system, while ffmpeg and poppler are already installed for most
// people. Embedding would bloat the binary for something one command
// installs.

/** What breaks without the program — goes into the warning. */
const PURPOSE: Record<string, string> = {
  tesseract: 'text recognition in images and scans',
  pdftotext: 'PDF text layer',
  pdftoppm: 'rendering PDF pages for recognition',
  ffmpeg: 'audio and video transcription',
  // 🔴 ffprobe LISTED SEPARATELY even though it ships in the same
  // package: durationOf() calls exactly this one, and an ffmpeg built
  // without it would report a duration of 0 with no explanation at all.
  ffprobe: 'audio and video duration',
  magick: 'image preparation for Florence-2',
};

/** How to install it, per each system's package manager. */
const INSTALL: Record<string, Record<string, string>> = {
  tesseract: {
    darwin: 'brew install tesseract tesseract-lang',
    linux: 'sudo apt install tesseract-ocr tesseract-ocr-rus',
    win32: 'scoop install tesseract',
  },
  // pdftotext and pdftoppm are one package: poppler
  pdftotext: {
    darwin: 'brew install poppler',
    linux: 'sudo apt install poppler-utils',
    win32: 'scoop install poppler',
  },
  pdftoppm: {
    darwin: 'brew install poppler',
    linux: 'sudo apt install poppler-utils',
    win32: 'scoop install poppler',
  },
  ffmpeg: {
    darwin: 'brew install ffmpeg',
    linux: 'sudo apt install ffmpeg',
    win32: 'scoop install ffmpeg',
  },
  ffprobe: {
    darwin: 'brew install ffmpeg',
    linux: 'sudo apt install ffmpeg',
    win32: 'scoop install ffmpeg',
  },
  magick: {
    darwin: 'brew install imagemagick',
    linux: 'sudo apt install imagemagick',
    win32: 'scoop install imagemagick',
  },
};

/**
 * Whether the program is in PATH.
 *
 * Bun.which rather than `command -v` through a shell: it starts no
 * process and behaves the same on Windows.
 */
export function hasTool(name: string): boolean {
  return Bun.which(name) !== null;
}

/**
 * The text about a missing program.
 *
 * Separated from the check so it can be tested for any system, not only
 * for the one the test happens to run on.
 *
 * The message carries the install command right away: a warning that
 * leaves you wondering what to do is no better than silence.
 */
export function describeMissing(name: string, platform = process.platform): string {
  const how = INSTALL[name]?.[platform];
  const purpose = PURPOSE[name];
  return `${name} is not installed`
    + (purpose ? ` (${purpose})` : '')
    + (how ? ` — install it: ${how}` : '');
}

/** Message about a missing program — or null when it is there. */
export function missingTool(name: string): string | null {
  return hasTool(name) ? null : describeMissing(name);
}

/**
 * Every external program the application uses.
 *
 * One list for everything: --status shows it, the TUI shows it. Two
 * copies would drift apart, and a person would see "all present" while
 * something was missing.
 */
export const TOOLS = [
  'pdftotext', 'pdftoppm', 'tesseract', 'ffmpeg', 'ffprobe', 'magick',
] as const;

export interface ToolInfo {
  name: string;
  purpose: string;
  /** Present in PATH. */
  ok: boolean;
  /** Install command for the current system. */
  install: string;
}

export function toolStatus(platform = process.platform): ToolInfo[] {
  return TOOLS.map((name) => ({
    name,
    purpose: PURPOSE[name] ?? '',
    ok: hasTool(name),
    install: INSTALL[name]?.[platform] ?? '',
  }));
}

/** First missing one from the list. The whole set is needed — one refusal is enough. */
export function missingAnyTool(...names: string[]): string | null {
  for (const n of names) {
    const m = missingTool(n);
    if (m) return m;
  }
  return null;
}
