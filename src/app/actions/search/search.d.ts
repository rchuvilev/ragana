import type { Citation } from '../../citation/citation.d';

/** What `--search --json` answers with. */
export interface SearchData {
  citations: Citation[];
  /** Present when the question was split; each part was searched for. */
  queries?: string[] | undefined;
  tookMs: number;
}
