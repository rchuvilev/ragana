// The project's shared types. Pulled in through JSDoc:
//   /** @type {import('../types/index.js').FileEntry} */
// A separate .d.ts rather than annotations in place: one and the same
// file record travels through snapshots, formats and the indexer, and a
// divergence in its shape is exactly what type checking must catch.

/** The format, determined from the content/extension. */
export type Format =
  | 'text' | 'pdf'
  | 'jpeg' | 'png' | 'gif' | 'bmp' | 'webp' | 'heic' | 'tiff'
  | 'audio' | 'video'
  | 'zip' | 'unknown';

/** The processing group: how a file turns into text. */
export type Kind =
  | 'text' | 'pdf' | 'image' | 'audio' | 'video' | 'archive' | 'unknown';

/** Whether OCR is needed: yes / no / only when there is no text layer. */
export type OcrMode = boolean | 'fallback';

export interface FormatInfo {
  kind: Kind;
  parser: string | null;
  parserVersion: number;
  ocr: OcrMode;
}

/** A file's record in a filesystem snapshot. */
export interface FileEntry {
  path: string;
  hash: string;
  size: number;
  mtime: number;
  format?: Format;
  parserVersion?: number;
}

/** The same without the path — as stored inside a snapshot. */
export interface SnapshotFile {
  hash: string;
  size: number;
  mtime: number;
  format: Format;
  parserVersion: number;
}

export interface Snapshot {
  ts: number;
  root: string;
  note: string;
  count: number;
  bytes: number;
  files: Record<string, SnapshotFile>;
}

/** A snapshot without the heavy files field — for a list in the interface. */
export type SnapshotMeta = Omit<Snapshot, 'files'>;

export interface Rename {
  from: string;
  to: string;
  hash: string;
}

/** The result of comparing two snapshots. */
export interface SnapshotDiff {
  added: string[];
  changed: string[];
  removed: string[];
  renamed: Rename[];
  same: string[];
}

/** A document chunk with the coordinates for a citation. */
export interface Chunk {
  id: string;
  path: string;
  text: string;
  /** Offset in characters from the start of the extracted text. */
  start: number;
  end: number;
  /** The page for a PDF/scan, when applicable. */
  page?: number;
  /** The chunk's sequence number within the file. */
  ord: number;
}

/** A vector search hit. */
export interface Hit {
  index: number;
  id: string;
  score: number;
}

/** A result with its text and source attached. */
export interface Citation {
  chunk: Chunk;
  score: number;
  /** How it was found: vector, keywords or both. */
  via: 'vector' | 'lexical' | 'hybrid';
}

export interface SerializedVectors {
  dim: number;
  size: number;
  ids: string[];
  data: Float32Array;
}
