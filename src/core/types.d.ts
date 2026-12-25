// The core's shared types. Pulled in through JSDoc:
//   /** @type {import('./types.js').Chunk} */
// A separate .d.ts rather than annotations in place: one and the same
// chunk travels through chunking, both indexes and the citations, and a
// divergence in its shape is exactly what type checking must catch.
//
// 🔴 It held ten more declarations — Format, Kind, FormatInfo,
// FileEntry, Snapshot and the rest — describing modules that were
// deleted with the browser shell. Types outlive their code silently:
// nothing fails to compile when a declaration loses its last user.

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
  /**
   * The markdown heading this chunk sits under. Metadata only: it is
   * fed to the LEXICAL arm, never to the embedder and never into the
   * quoted text.
   */
  heading?: string;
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
