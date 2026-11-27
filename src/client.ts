// Talking to the daemon: connect, or start one and connect.
//
// EVERY caller here sits on a path where hanging is worse than failing
// — the prompt hook runs before a developer's own message. So there is
// a deadline and a null, never a wait.

import { createConnection } from 'node:net';
import { unlink } from 'node:fs/promises';
import { socketPath, type SearchRequest, type SearchResponse } from './serve.ts';
import type { Layout } from './workspace.ts';

/**
 * How long to wait in total. Measured: a cold daemon needs ~1.4 s to be
 * ready (812 ms model + 490 ms index), so a caller that can afford to
 * wait gets five seconds; the hook passes its own 800 ms.
 */
const DEFAULT_TIMEOUT_MS = 5000;

function once(
  path: string, req: SearchRequest, timeoutMs: number,
): Promise<SearchResponse | null> {
  return new Promise((resolve) => {
    let settled = false;
    const done = (v: SearchResponse | null): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { sock.destroy(); } catch { /* already gone */ }
      resolve(v);
    };
    const timer = setTimeout(() => done(null), timeoutMs);
    const sock = createConnection(path, () => sock.write(JSON.stringify(req) + '\n'));
    let buf = '';
    sock.on('data', (d) => {
      buf += d.toString();
      const nl = buf.indexOf('\n');
      if (nl < 0) return;
      try {
        const parsed = JSON.parse(buf.slice(0, nl));
        // An { error } answer is a real answer, but not a result: the
        // caller gets null and decides, rather than seeing a half-shape.
        done(parsed.error ? null : parsed as SearchResponse);
      } catch {
        done(null);
      }
    });
    sock.on('error', () => done(null));
  });
}

/** The command that re-runs this program: a binary, or bun plus main.ts. */
function selfArgv(): string[] {
  const exec = process.execPath;
  return /[\\/]bun(\.exe)?$/.test(exec)
    ? [exec, 'run', new URL('./main.ts', import.meta.url).pathname]
    : [exec];
}

/**
 * One request to the daemon, starting it if there is none.
 *
 * @returns the answer, or null when none arrived within the deadline —
 *          no index, no daemon, a crashed one, or simply still loading.
 *          The caller must treat null as "no context this time", never
 *          as an error worth showing.
 */
export async function askDaemon(
  layout: Layout,
  req: SearchRequest,
  opts: { spawn?: boolean; timeoutMs?: number } = {},
): Promise<SearchResponse | null> {
  const path = socketPath(layout.base, layout.project);
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const deadline = Date.now() + timeoutMs;

  const first = await once(path, req, timeoutMs);
  if (first) return first;
  if (opts.spawn === false) return null;
  if (Date.now() >= deadline) return null;

  // 🔴 A LEFTOVER SOCKET FILE from a killed daemon makes the new one
  // fail at listen() with EADDRINUSE. Without this unlink every prompt
  // would spawn a daemon that cannot start and then wait out the whole
  // deadline.
  if (process.platform !== 'win32') await unlink(path).catch(() => { /* none */ });

  Bun.spawn(
    [...selfArgv(), '--serve', '--project', layout.project, '--home', layout.base],
    {
      // Detached, with no streams: the daemon outlives this process, and
      // an inherited stdout would mix its output into a prompt.
      stdin: 'ignore', stdout: 'ignore', stderr: 'ignore',
    },
  ).unref();

  while (Date.now() < deadline) {
    await Bun.sleep(120);
    const left = deadline - Date.now();
    if (left <= 0) break;
    const res = await once(path, req, Math.max(200, left));
    if (res) return res;
  }
  return null;
}
