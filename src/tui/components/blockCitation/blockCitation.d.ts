import type { Citation } from '../../../app/citation/citation.d';

export interface BlockCitationProps {
  citation: Citation;
  /** 1-based, as it is printed next to the quote. */
  index: number;
}
