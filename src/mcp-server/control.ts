/**
 * Starting and stopping the MCP server from the command line.
 *
 * 🔴 WHY A PID FILE. `--mcp --stop` runs in a DIFFERENT process from
 * the one holding the port, and the TUI's "Stop MCP" is a third. There
 * is no handle to pass between them, so the running server writes down
 * where it is and the stopper reads that.
 *
 * 🔴 AND WHY THE PORT IS VERIFIED BEFORE KILLING. A pid file outlives
 * a crash, and pids are reused: killing whatever now owns that number
 * could stop something that has nothing to do with ragana. The record
 * carries the port, and the stopper only kills a pid that is still
 * answering as ragana on it.
 */

import { join } from 'node:path';
import { readFile, writeFile, unlink, mkdir } from 'node:fs/promises';

export const DEFAULT_PORT = 53901;

export interface McpRecord {
  pid: number;
  port: number;
  project: string;
  startedAt: string;
}

const fileFor = (base: string): string => join(base, 'mcp.json');

export async function writeRecord(base: string, rec: McpRecord): Promise<void> {
  await mkdir(base, { recursive: true });
  await writeFile(fileFor(base), JSON.stringify(rec, null, 2) + '\n');
}

export async function readRecord(base: string): Promise<McpRecord | null> {
  try {
    const raw = await readFile(fileFor(base), 'utf8');
    const rec = JSON.parse(raw) as McpRecord;
    if (typeof rec.pid !== 'number' || typeof rec.port !== 'number') return null;
    return rec;
  } catch {
    return null;
  }
}

export async function clearRecord(base: string): Promise<void> {
  await unlink(fileFor(base)).catch(() => { /* already gone is the goal */ });
}

/** Is a process with this pid alive? Signal 0 asks without sending anything. */
export function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/**
 * Does something answer as ragana on this port?
 *
 * 🔴 THE IDENTITY CHECK, not just "is the port open". Another program
 * on 53901 is not our server, and reporting it as running would be a
 * lie the user acts on.
 */
export async function answering(port: number, timeoutMs = 1500): Promise<boolean> {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/mcp`, {
      method: 'GET',
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) return false;
    const body = await res.json() as { name?: string };
    return body.name === 'ragana';
  } catch {
    return false;
  }
}

export interface StatusReport {
  running: boolean;
  pid?: number;
  port?: number;
  /** Set when a record exists but the server behind it does not. */
  stale?: boolean;
}

export async function status(base: string): Promise<StatusReport> {
  const rec = await readRecord(base);
  if (!rec) return { running: false };
  if (!alive(rec.pid) || !(await answering(rec.port))) {
    return { running: false, stale: true, pid: rec.pid, port: rec.port };
  }
  return { running: true, pid: rec.pid, port: rec.port };
}

export interface StopResult {
  stopped: boolean;
  /** Why not, in the CLI's own words. */
  reason?: string;
  port?: number;
}

export async function stopServer(base: string): Promise<StopResult> {
  const rec = await readRecord(base);
  if (!rec) return { stopped: false, reason: 'no MCP server was started from this workspace' };

  if (!alive(rec.pid)) {
    await clearRecord(base);
    return { stopped: false, reason: `no process ${rec.pid}; cleared the stale record`, port: rec.port };
  }
  // 🔴 Identity before signal: see the header. A reused pid must not be
  // killed because a crashed server once owned it.
  if (!(await answering(rec.port))) {
    await clearRecord(base);
    return {
      stopped: false,
      port: rec.port,
      reason: `process ${rec.pid} is not answering as ragana on ${rec.port}; `
        + 'cleared the record rather than killing it',
    };
  }

  process.kill(rec.pid, 'SIGTERM');
  // Give it a moment to let go of the port, then confirm by the port
  // itself — the pid disappearing is not the same as the port being free.
  for (let i = 0; i < 20; i += 1) {
    await Bun.sleep(100);
    if (!(await answering(rec.port, 300))) break;
  }
  await clearRecord(base);
  return { stopped: true, port: rec.port };
}
