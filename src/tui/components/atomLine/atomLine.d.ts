export type AtomLineTone = 'plain' | 'muted' | 'ok' | 'warn' | 'accent' | 'brand';

export interface AtomLineProps {
  text: string;
  tone?: AtomLineTone | undefined;
  bold?: boolean | undefined;
  italic?: boolean | undefined;
  /**
   * 🔴 'truncate' keeps a row ONE line. A label as wide as its column
   * wraps onto the next one and the grid stops lining up — "Claude
   * /ragana-search" did exactly that.
   */
  wrap?: 'wrap' | 'truncate' | undefined;
}
