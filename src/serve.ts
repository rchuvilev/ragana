// The resident search process.
//
// MEASURED on a real base of 20 510 chunks (977 files):
//   loading the E5 model            812 ms
//   reading the index with vectors  490 ms   (30 MB of Float32)
//   embedding the query              41 ms
//   brute-force cosine over all      8 ms
// So a cold process answers in ~1.4 s and a warm one in ~60 ms. The
// prompt hook runs on EVERY message a developer types — that gap is
// the whole reason this file exists.
//
// It also fixes a defect in the MCP path: the server used to build the
// in-memory index on every tools/call, paying the full cold cost per
// query.
//
// THE PROTOCOL IS ONE LINE OF JSON IN, ONE LINE OUT. Not HTTP and not
// JSON-RPC: the socket has exactly one consumer and it is ours, so a
// framing layer would be ceremony with a dependency attached.

import { createServer, type Socket } from 'node:net';
import { createHash } from 'node:crypto';
import { stat, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { RagStore } from './store.ts';
import { writeSearchLog, type Layout } from './workspace.ts';
import { LOG_CITATIONS } from './commands.ts';
import type { Embedder } from './types.ts';
import type { SearchMode, Searcher } from './search.ts';

/** A citation as it crosses the socket: no classes, no Float32Array. */
export interface WireCitation {
  path: string;
  label: string | null;
  page: number | null;
  startSec: number | null;
  endSec: number | null;
  score: number;
  via: string;
  text: string;
}

export interface SearchRequest {
  op: 'search';
  query: string;
  k?: number;
  mode?: SearchMode;
  minScore?: number;
  expand?: boolean;
}

export interface SearchResponse {
  citations: WireCitation[];
  tookMs: number;
  /** The in-memory index was rebuilt for this request: somebody indexed. */
  stale: boolean;
  project: string;
  /** The search log, where the citations the budget cut are kept. */
  log: string;
}

/**
 * The socket's path IS the registry of running daemons: it is derived
 * from the workspace and the project, so two projects never share one
 * and nothing has to keep a list.
 *
 * A hash rather than the path itself: a unix socket path is capped at
 * 104 bytes on macOS, and a workspace a few directories deep would
 * overflow it — with a failure at bind() rather than anywhere obvious.
 */
export function socketPath(base: string, project: string): string {
  const key = createHash('sha1').update(`${base}\0${project}`).digest('hex').slice(0, 16);
  return process.platform === 'win32'
    ? `\\\\.\\pipe\\ragana-${key}`
    : join(tmpdir(), `ragana-${key}.sock`);
}

const DEFAULT_IDLE_MS = 30 * 60 * 1000;

export async function runServe(
  layout: Layout,
  makeEmbedder: (db: string) => Promise<Embedder>,
  opts: { idleMs?: number } = {},
): Promise<number> {
  const idleMs = opts.idleMs ?? DEFAULT_IDLE_MS;
  const path = socketPath(layout.base, layout.project);

  // 🔴 A SOCKET FILE LEFT BY A KILLED DAEMON makes listen() fail with
  // EADDRINUSE. Without this unlink the client would respawn a daemon
  // that cannot start, on every single prompt.
  if (process.platform !== 'win32') await unlink(path).catch(() => { /* none left */ });

  let embedder: Embedder | null = null;
  let searcher: Searcher | null = null;
  let store: RagStore | null = null;
  let builtFrom = '';
  /** One search at a time: the embedder is a single WASM instance. */
  let queue: Promise<unknown> = Promise.resolve();

  /**
   * What the in-memory index was built from.
   *
   * 🔴 FILE TIMES ARE USELESS HERE, and both obvious variants were
   * tried. The mtime of ragana-db.sqlite never moves, because the
   * database runs in `journal_mode = WAL` and an --index run appends to
   * the -wal file. Watching the -wal instead made the daemon rebuild on
   * EVERY request — 880 ms apiece, measured — because the embedding
   * cache (src/cache.ts) shares the same database and writes the
   * query's vector on every search. The daemon was invalidating itself.
   *
   * So freshness keys on the INDEX, not on the file:
   *   - the inode, which changes when --reset recreates the database;
   *   - the generation stamped by the indexer at the end of a run,
   *     which is the only event that actually changes what is searched.
   * A database indexed before generations existed falls back to the
   * chunk count, which at least catches additions and deletions.
   */
  const stamp = async (): Promise<string> => {
    const ino = await stat(layout.dbFile).then((s) => String(s.ino)).catch(() => '0');
    if (!store) return `${ino}:?`;
    try {
      return `${ino}:${store.getMeta('generation') ?? `n${store.chunkCount()}`}`;
    } catch {
      return `${ino}:?`;
    }
  };

  /**
   * Rereads the index when it has changed. Honest about what happened:
   * the answer says `stale` when a rebuild was needed.
   */
  const build = async (): Promise<boolean> => {
    if (searcher && (await stamp()) === builtFrom) return false;
    store?.close();
    store = new RagStore(layout.dbFile, 384);
    embedder ??= await makeEmbedder(layout.dbFile);
    const { Searcher: S } = await import('./search.ts');
    searcher = new S(store, embedder);
    searcher.setDocsDir(layout.docsDir);
    // Read AFTER the rebuild, through the NEW connection: the stamp is
    // taken from the database we actually just read.
    builtFrom = await stamp();
    return true;
  };

  const search = async (req: SearchRequest): Promise<SearchResponse> => {
    const t0 = Date.now();
    const stale = await build();
    const { sourceOf } = await import('./search.ts');
    const k = Math.max(1, Math.min(50, Number(req.k ?? 5)));
    const res = await searcher!.search(String(req.query ?? ''), {
      // One search serves both: the caller takes k, the log takes the
      // rest. Running it twice would pay for the query embedding twice.
      k: Math.max(k, LOG_CITATIONS),
      expand: req.expand !== false,
      mode: req.mode ?? 'hybrid',
      ...(req.minScore !== undefined ? { minScore: req.minScore } : {}),
    });
    const log = await writeSearchLog(
      layout.searchesDir, req.query,
      res.citations.slice(0, LOG_CITATIONS)
        .map((c) => ({ path: sourceOf(c.chunk), text: c.chunk.text })),
    );
    return {
      citations: res.citations.slice(0, k).map((c) => ({
        path: c.chunk.path,
        label: c.chunk.label ?? null,
        page: c.chunk.page ?? null,
        startSec: c.chunk.startSec ?? null,
        endSec: c.chunk.endSec ?? null,
        score: Number(c.score.toFixed(5)),
        via: c.via,
        text: c.chunk.text,
      })),
      tookMs: Date.now() - t0,
      stale,
      project: layout.project,
      log,
    };
  };

  return new Promise<number>((resolve) => {
    let idle: ReturnType<typeof setTimeout> | null = null;
    let done = false;
    const server = createServer();

    const finish = (): void => {
      if (done) return;
      done = true;
      if (idle) clearTimeout(idle);
      store?.close();
      // Nothing is listening any more; the file would otherwise outlive
      // us and block the next daemon.
      if (process.platform !== 'win32') unlink(path).catch(() => { /* gone */ });
      server.close(() => resolve(0));
    };

    const touch = (): void => {
      if (idle) clearTimeout(idle);
      // 30 MB of vectors and a loaded model are not worth holding for a
      // session that ended an hour ago.
      idle = setTimeout(finish, idleMs);
    };

    const answer = (sock: Socket, body: unknown): void => {
      try {
        sock.write(JSON.stringify(body) + '\n');
      } catch { /* the client left mid-request */ }
    };

    server.on('connection', (sock: Socket) => {
      touch();
      let buf = '';
      sock.on('data', (d) => {
        buf += d.toString();
        for (;;) {
          const nl = buf.indexOf('\n');
          if (nl < 0) break;
          const line = buf.slice(0, nl).trim();
          buf = buf.slice(nl + 1);
          if (!line) continue;
          queue = queue.then(async () => {
            let req: { op?: string };
            try {
              req = JSON.parse(line);
            } catch {
              answer(sock, { error: 'malformed request' });
              return;
            }
            try {
              if (req.op === 'search') {
                answer(sock, await search(req as SearchRequest));
              } else if (req.op === 'shutdown') {
                answer(sock, { ok: true });
                sock.end();
                finish();
                return;
              } else {
                answer(sock, { error: `unknown op: ${String(req.op)}` });
              }
            } catch (e) {
              // A failed search must not take the daemon with it: the
              // next prompt would then pay the cold start again.
              answer(sock, { error: (e as Error).message });
            }
            touch();
          });
        }
      });
      sock.on('error', () => { /* the client left; nothing to do */ });
    });

    server.on('error', () => resolve(1));
    server.listen(path, () => touch());
  });
}
