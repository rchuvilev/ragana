import type { Citation } from './citation.d';

/**
 * The coordinate that makes a citation checkable.
 *
 * `label` already carries a timecode for audio and video; a page number
 * only exists for PDFs and scans, and page 0 is a real page — so the
 * check is against null and undefined, never against falsiness.
 */
export function coordinateOf(citation: Citation): string {
  if (citation.label) return citation.label;
  return citation.page === null || citation.page === undefined ? '' : `p. ${citation.page}`;
}
