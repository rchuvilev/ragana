/** One external program the indexer needs, as `--status` reports it. */
export interface ToolRow {
  name: string;
  ok: boolean;
  /** How to install it, when the CLI knows. */
  install?: string | undefined;
}
