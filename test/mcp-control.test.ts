// Starting, finding and stopping the server across processes.
//
// 🔴 THE DANGEROUS ONE IS `stopServer`. It reads a pid from a file and
// sends it a signal, and pid files outlive crashes while pids get
// reused. "Stop MCP" killing an unrelated process because a dead server
// once had that number is the worst failure this code could have, so
// the identity check has its own test with a positive control.

import { test, expect, describe, afterEach } from 'bun:test';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  writeRecord, readRecord, clearRecord, status, stopServer, alive, answering, DEFAULT_PORT,
} from '../src/mcp-server/control.ts';
import { startMcpServer, type McpServerHandle } from '../src/mcp-server/mcp.ts';
import { ensureWorkspace } from '../src/cli/workspace.ts';
import { stubEmbedder } from './fixtures.ts';

let running: McpServerHandle | null = null;
afterEach(() => { running?.stop(); running = null; });

const base = (): Promise<string> => mkdtemp(join(tmpdir(), 'ragana-ctl-'));

describe('the MCP record', () => {
  test('the default port is the documented one', () => {
    expect(DEFAULT_PORT).toBe(53901);
  });

  test('written, read back, cleared', async () => {
    const b = await base();
    await writeRecord(b, { pid: 1234, port: 53901, project: 'default', startedAt: 'now' });
    expect((await readRecord(b))?.port).toBe(53901);
    await clearRecord(b);
    expect(await readRecord(b)).toBeNull();
  });

  test('a corrupt record reads as none, not as a crash', async () => {
    const b = await base();
    await writeFile(join(b, 'mcp.json'), 'not json at all');
    expect(await readRecord(b)).toBeNull();
  });

  test('clearing a record that is not there is fine', async () => {
    await clearRecord(await base());
  });
});

describe('status', () => {
  test('no record means not running', async () => {
    expect((await status(await base())).running).toBe(false);
  });

  test('🔴 a record whose process is gone is stale, not running', async () => {
    const b = await base();
    // pid 2^22 is above every pid_max in use; nothing can own it.
    await writeRecord(b, { pid: 4_194_304, port: 53999, project: 'd', startedAt: 'now' });
    const s = await status(b);
    expect(s.running).toBe(false);
    expect(s.stale).toBe(true);
  });

  test('a live server reports running, with its port', async () => {
    const b = await base();
    const { layout } = await ensureWorkspace(b, 'default');
    running = await startMcpServer({ layout, port: 0, makeEmbedder: async () => stubEmbedder() });
    await writeRecord(b, {
      pid: process.pid, port: running.port, project: 'default', startedAt: 'now',
    });
    const s = await status(b);
    expect(s.running).toBe(true);
    expect(s.port).toBe(running.port);
  });
});

describe('answering', () => {
  test('🔴 identifies ragana specifically, not merely an open port', async () => {
    // The positive control is the real server below; this is the
    // negative one — a port that is open and is NOT us.
    const other = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: () => Response.json({ name: 'something-else' }) });
    try {
      expect(await answering(other.port)).toBe(false);
    } finally { other.stop(true); }

    const b = await base();
    const { layout } = await ensureWorkspace(b, 'default');
    running = await startMcpServer({ layout, port: 0, makeEmbedder: async () => stubEmbedder() });
    expect(await answering(running.port)).toBe(true);
  });

  test('a closed port is not answering', async () => {
    const probe = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: () => new Response('') });
    const port = probe.port;
    probe.stop(true);
    expect(await answering(port, 300)).toBe(false);
  });
});

describe('stopServer', () => {
  test('nothing to stop says so instead of failing', async () => {
    const r = await stopServer(await base());
    expect(r.stopped).toBe(false);
    expect(r.reason).toContain('no MCP server');
  });

  test('🔴 a pid that is NOT ragana is never signalled', async () => {
    // The whole reason the identity check exists. The record points at
    // THIS test process — alive, and certainly not to be killed — on a
    // port where nothing answers. A stopper that trusted the pid file
    // would terminate the test run itself, which is a failure mode
    // worth one test of its own.
    const b = await base();
    const dead = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: () => new Response('') });
    const freePort = dead.port;
    dead.stop(true);

    await writeRecord(b, { pid: process.pid, port: freePort, project: 'd', startedAt: 'now' });
    const r = await stopServer(b);

    expect(r.stopped).toBe(false);
    expect(r.reason).toContain('not answering as ragana');
    expect(alive(process.pid)).toBe(true);        // the positive control: we are still here
    expect(await readRecord(b)).toBeNull();       // and the bad record is gone
  });

  test('a stale record is cleared and reported, not signalled', async () => {
    const b = await base();
    await writeRecord(b, { pid: 4_194_304, port: 53998, project: 'd', startedAt: 'now' });
    const r = await stopServer(b);
    expect(r.stopped).toBe(false);
    expect(r.reason).toContain('no process');
    expect(await readRecord(b)).toBeNull();
  });
});
