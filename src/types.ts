// Shared types of the Bun layer.
//
// A chunk carries a COORDINATE into the original (page or timecode) —
// without it a citation does not say where to look, and loses its point.

export interface Chunk {
  id: string;
  /** Path relative to knowledgebase. */
  path: string;
  ord: number;
  text: string;
  /** Offsets into the MD transcript. */
  start: number;
  end: number;
  /** Page — for PDFs and images. */
  page?: number;
  /** Timecode — for audio and video. */
  startSec?: number;
  endSec?: number;
  /** Ready-made label: "p. 3" or "01:05-01:30". */
  label?: string;
}

export interface Hit {
  index: number;
  id: string;
  score: number;
}

export interface Citation {
  chunk: Chunk;
  score: number;
  via: 'vector' | 'lexical' | 'hybrid';
}

export interface Embedder {
  dim: number;
  embed(texts: string[]): Promise<Float32Array[]>;
}

export interface Progress {
  phase:
    // indexing
    | 'scan' | 'extract' | 'chunk' | 'embed' | 'store'
    // search: the model, building the in-memory index, the query itself
    | 'model' | 'load' | 'query'
    | 'done';
  done: number;
  total: number;
  file?: string;
  note?: string;
  /** Estimated time remaining, in seconds. */
  etaSec?: number;
}
