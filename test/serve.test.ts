// The daemon and its client.
//
// A deterministic stand-in replaces the real embedder: loading it costs
// 812 ms measured, and what is under test here is the protocol, the
// freshness check and the failure modes — not ranking quality.

import { describe, expect, test } from 'bun:test';
import { createConnection } from 'node:net';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { socketPath, runServe } from '../src/serve.ts';
import { askDaemon } from '../src/client.ts';
import { ensureWorkspace } from '../src/workspace.ts';
import { RagStore } from '../src/store.ts';
import type { Chunk, Embedder } from '../src/types.ts';

const work = () => mkdtemp(join(tmpdir(), 'ragana-serve-'));

/** Four dimensions of character counts: enough to rank, cheap to run. */
const fakeEmbedder = async (): Promise<Embedder> => ({
  dim: 4,
  async embed(texts: string[]) {
    return texts.map((t) => {
      const v = new Float32Array(4);
      for (let i = 0; i < t.length; i++) v[i % 4]! += t.charCodeAt(i) / 1000;
      const n = Math.hypot(v[0]!, v[1]!, v[2]!, v[3]!) || 1;
      return new Float32Array([v[0]! / n, v[1]! / n, v[2]! / n, v[3]! / n]);
    });
  },
});

const chunk = (rel: string, text: string): Chunk => ({
  id: `${rel}#0`, path: rel, ord: 0, text, start: 0, end: text.length,
});

async function put(dbFile: string, rel: string, text: string): Promise<void> {
  const emb = await fakeEmbedder();
  const [vec] = await emb.embed([text]);
  const store = new RagStore(dbFile, 4);
  try {
    store.putChunks(rel, [chunk(rel, text)], [vec!]);
  } finally {
    store.close();
  }
}

/** One request over the socket, bypassing the client's spawn logic. */
function call(path: string, req: unknown): Promise<any> {
  return new Promise((resolve, reject) => {
    const sock = createConnection(path, () => sock.write(JSON.stringify(req) + '\n'));
    let buf = '';
    sock.on('data', (d) => {
      buf += d.toString();
      const nl = buf.indexOf('\n');
      if (nl >= 0) {
        sock.end();
        resolve(JSON.parse(buf.slice(0, nl)));
      }
    });
    sock.on('error', reject);
  });
}

describe('the daemon', () => {
  test('socketPath differs per project and lives in the temp directory', () => {
    const a = socketPath('/base', 'default');
    const b = socketPath('/base', 'work');
    const c = socketPath('/other', 'default');
    expect(a).not.toBe(b);
    expect(a).not.toBe(c);
    expect(a.startsWith(tmpdir())).toBe(true);
    // A unix socket path is capped at 104 bytes on macOS, which is why
    // the name is a hash and not the workspace path.
    expect(a.length).toBeLessThan(104);
  });

  test('answers a search and names the project', async () => {
    const base = await work();
    const { layout } = await ensureWorkspace(base, 'default');
    await put(layout.dbFile, 'doc.txt', 'the deductible is 300 euro per claim');

    const stopped = runServe(layout, fakeEmbedder, { idleMs: 60_000 });
    await Bun.sleep(150);
    const res = await call(socketPath(base, 'default'), {
      op: 'search', query: 'deductible', k: 1, minScore: 0, expand: false,
    });
    expect(res.project).toBe('default');
    expect(res.citations.length).toBe(1);
    expect(res.citations[0].text).toContain('300 euro');
    expect(typeof res.log).toBe('string');
    expect(await Bun.file(res.log).exists()).toBe(true);

    await call(socketPath(base, 'default'), { op: 'shutdown' });
    expect(await stopped).toBe(0);
  });

  test('an unknown operation is an error, not a crash', async () => {
    const base = await work();
    const { layout } = await ensureWorkspace(base, 'default');
    const stopped = runServe(layout, fakeEmbedder, { idleMs: 60_000 });
    await Bun.sleep(150);
    const path = socketPath(base, 'default');

    expect((await call(path, { op: 'nonsense' })).error).toContain('nonsense');
    // A malformed line must not take the daemon with it either
    const sock = createConnection(path, () => sock.write('{not json\n'));
    await Bun.sleep(50);
    sock.destroy();
    expect((await call(path, { op: 'nonsense' })).error).toBeDefined();

    await call(path, { op: 'shutdown' });
    expect(await stopped).toBe(0);
  });

  test('exits on its own when idle', async () => {
    const base = await work();
    const { layout } = await ensureWorkspace(base, 'default');
    // 30 MB of vectors and a loaded model are not worth holding for a
    // session that ended.
    expect(await runServe(layout, fakeEmbedder, { idleMs: 200 })).toBe(0);
  });

  test('rereads the index after it changes on disk', async () => {
    const base = await work();
    const { layout } = await ensureWorkspace(base, 'default');
    await put(layout.dbFile, 'a.txt', 'first document about rates and fees');

    const stopped = runServe(layout, fakeEmbedder, { idleMs: 60_000 });
    await Bun.sleep(150);
    const ask = { op: 'search' as const, query: 'rates', k: 5, minScore: 0, expand: false };

    const first = await askDaemon(layout, ask, { spawn: false });
    expect(first!.citations.length).toBe(1);
    expect(first!.stale).toBe(true);    // the first build counts as one

    const second = await askDaemon(layout, ask, { spawn: false });
    expect(second!.stale).toBe(false);  // nothing changed since

    await Bun.sleep(20);
    await put(layout.dbFile, 'b.txt', 'second document about rates and fees');

    const third = await askDaemon(layout, ask, { spawn: false });
    expect(third!.stale).toBe(true);
    expect(third!.citations.length).toBe(2);

    await call(socketPath(base, 'default'), { op: 'shutdown' });
    expect(await stopped).toBe(0);
  });

  test('a write that is not an index change does not invalidate anything', async () => {
    // 🔴 THE DAEMON USED TO INVALIDATE ITSELF. The embedding cache
    // (src/cache.ts) shares this database and writes the query's vector
    // on every search, so a freshness check based on the file's mtime
    // rebuilt the whole index on EVERY request — 880 ms apiece on a
    // real base, measured.
    const base = await work();
    const { layout } = await ensureWorkspace(base, 'default');
    await put(layout.dbFile, 'a.txt', 'a document about rates and fees');

    const stopped = runServe(layout, fakeEmbedder, { idleMs: 60_000 });
    await Bun.sleep(150);
    const ask = { op: 'search' as const, query: 'rates', k: 3, minScore: 0, expand: false };

    expect((await askDaemon(layout, ask, { spawn: false }))!.stale).toBe(true);

    // Somebody else writes to the same database without touching the index
    const writer = new RagStore(layout.dbFile, 4);
    writer.setMeta('embedding-cache-would-write-here', 'x');
    writer.close();

    expect((await askDaemon(layout, ask, { spawn: false }))!.stale).toBe(false);

    await call(socketPath(base, 'default'), { op: 'shutdown' });
    expect(await stopped).toBe(0);
  });
});

describe('askDaemon', () => {
  test('returns null instead of hanging when nobody is listening', async () => {
    const base = await work();
    const { layout } = await ensureWorkspace(base, 'default');
    const t0 = Date.now();
    const res = await askDaemon(layout, { op: 'search', query: 'x' }, {
      spawn: false, timeoutMs: 300,
    });
    expect(res).toBeNull();
    expect(Date.now() - t0).toBeLessThan(2000);
  });

  test('a stale socket file does not block a fresh daemon', async () => {
    // 🔴 A FILE LEFT BY A KILLED DAEMON makes listen() fail with
    // EADDRINUSE, and every prompt would then pay the whole deadline.
    const base = await work();
    const { layout } = await ensureWorkspace(base, 'default');
    await put(layout.dbFile, 'a.txt', 'anything at all about rates');
    await writeFile(socketPath(base, 'default'), 'not a socket', 'utf8');

    const stopped = runServe(layout, fakeEmbedder, { idleMs: 60_000 });
    await Bun.sleep(150);
    const res = await askDaemon(layout, {
      op: 'search', query: 'rates', k: 3, minScore: 0, expand: false,
    }, { spawn: false });
    expect(res).not.toBeNull();

    await call(socketPath(base, 'default'), { op: 'shutdown' });
    expect(await stopped).toBe(0);
  });
});
