/** How a citation was found. The label matters more than the score. */
export type Via = 'hybrid' | 'vector' | 'lexical';

export interface Citation {
  path: string;
  text: string;
  score: number;
  via: Via;
  /** A page for a PDF or a scan; `label` carries a timecode instead. */
  page?: number | null | undefined;
  label?: string | undefined;
}
