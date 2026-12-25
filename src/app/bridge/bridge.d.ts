// The seam between the state and the process that answers it.

export interface CliResult {
  code: number;
  stdout: string;
  stderr: string;
}

export interface JsonResult<T> {
  code: number;
  data: T | null;
  /** Empty when the call succeeded; the CLI's own words when it did not. */
  message: string;
}

/**
 * How the state reaches the CLI — the one thing it cannot do itself.
 *
 * 🔴 A FUNCTION AND NOT AN INTERFACE. There used to be a `Bridge` with
 * run/confirm/pickFolder/pickFile/copyText/log, because a second shell
 * (a Neutralino window) answered the same calls with native dialogs.
 * With one shell the other five had no caller, and an interface with
 * one implementation is a layer that only costs a file to read.
 *
 * `onProgress` receives the lines the CLI marks with \x01 — they are
 * NOT part of the result, and a caller that forgets to split them off
 * ends up parsing progress as JSON.
 */
export type RunCli = (
  args: string[],
  onProgress?: ((line: string) => void) | null,
) => Promise<CliResult>;
