// MCP server over stdio.
//
// Why, when there is a CLI with --json: a model should not have to
// parse text output and guess its format. MCP gives a typed contract —
// a tool description, an argument schema and a structured answer. That
// is the project's main goal: plugging into any model's pipeline.
//
// The protocol is implemented by hand, without an SDK: exactly three
// methods are needed (initialize, tools/list, tools/call), and the
// dependency would have to be embedded into the binary for a hundred
// lines of work.

import { ensureWorkspace, writeSearchLog } from './workspace.ts';
import { LOG_CITATIONS } from './commands.ts';
import { RagStore } from './store.ts';
import type { Embedder } from './types.ts';

interface Request {
  jsonrpc: '2.0';
  id?: number | string | null;
  method: string;
  params?: Record<string, unknown>;
}

const PROTOCOL_VERSION = '2024-11-05';

const TOOLS = [
  {
    name: 'search_documents',
    description:
      'Search the user\'s local documents and return verbatim citations. '
      + 'Gives excerpts with the file path and a coordinate: a page number '
      + 'for PDFs and images, a timecode for audio and video. Use it when '
      + 'the question concerns the contents of the user\'s files.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'A question in natural language' },
        limit: {
          type: 'integer', description: 'How many citations to return (5 by default)',
          minimum: 1, maximum: 20,
        },
        mode: {
          type: 'string', enum: ['hybrid', 'vector', 'lexical'],
          description: 'Search mode: hybrid (default), vector — by meaning, lexical — by words',
        },
      },
      required: ['query'],
    },
  },
  {
    name: 'index_status',
    description:
      'State of the local database: how many files and chunks are indexed, '
      + 'and where the documents folder is.',
    inputSchema: { type: 'object', properties: {} },
  },
] as const;

function reply(id: Request['id'], result: unknown): void {
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\n');
}

function fail(id: Request['id'], code: number, message: string): void {
  process.stdout.write(
    JSON.stringify({ jsonrpc: '2.0', id, error: { code, message } }) + '\n',
  );
}

/** A tool's text answer in MCP format. */
function toolText(text: string, isError = false): unknown {
  return { content: [{ type: 'text', text }], isError };
}

export async function runMcp(makeEmbedder: (db: string) => Promise<Embedder>): Promise<number> {
  const { layout } = await ensureWorkspace(
    process.env.RAGANA_HOME ?? undefined,
  );

  // The embedder is brought up LAZILY: loading the model costs 6-7 s,
  // and there is no reason to pay that for index_status, which does not
  // need the model.
  let embedder: Embedder | null = null;
  const getEmbedder = async (): Promise<Embedder> => {
    embedder ??= await makeEmbedder(layout.dbFile);
    return embedder;
  };

  const handle = async (req: Request): Promise<void> => {
    switch (req.method) {
      case 'initialize':
        reply(req.id, {
          protocolVersion: PROTOCOL_VERSION,
          capabilities: { tools: {} },
          serverInfo: { name: 'ragana', version: '0.1.0' },
        });
        return;

      case 'notifications/initialized':
        return; // a notification, no answer required

      case 'tools/list':
        reply(req.id, { tools: TOOLS });
        return;

      case 'tools/call': {
        const name = String(req.params?.name ?? '');
        const args = (req.params?.arguments ?? {}) as Record<string, unknown>;

        if (name === 'index_status') {
          const store = new RagStore(layout.dbFile, 384);
          try {
            reply(req.id, toolText(JSON.stringify({
              docsDir: layout.docsDir,
              files: store.fileCount(),
              chunks: store.chunkCount(),
            }, null, 2)));
          } finally {
            store.close();
          }
          return;
        }

        if (name === 'search_documents') {
          const query = String(args.query ?? '').trim();
          if (!query) {
            reply(req.id, toolText('Empty query', true));
            return;
          }

          const store = new RagStore(layout.dbFile, 384);
          try {
            if (store.chunkCount() === 0) {
              // An honest statement of the cause instead of an empty
              // result: the model has to tell the user what to do.
              reply(req.id, toolText(
                'The database is empty. Put documents into ' + layout.docsDir
                + ' and run the indexing (ragana --index).', true,
              ));
              return;
            }

            const { Searcher, sourceOf } = await import('./search.ts');
            const searcher = new Searcher(store, await getEmbedder());
            searcher.setDocsDir(layout.docsDir);

            const limit = Math.min(20, Math.max(1, Number(args.limit ?? 5)));
            // The same deal as in the CLI: the model gets `limit`
            // citations, the log keeps up to LOG_CITATIONS of them, from
            // one search. See the comment in commands.ts.
            const res = await searcher.search(query, {
              k: Math.max(limit, LOG_CITATIONS),
              mode: (typeof args.mode === 'string' ? args.mode : 'hybrid') as never,
            });
            const shown = res.citations.slice(0, limit);

            await writeSearchLog(
              layout.searchesDir, query,
              res.citations.slice(0, LOG_CITATIONS)
                .map((c) => ({ path: sourceOf(c.chunk), text: c.chunk.text })),
            );

            if (shown.length === 0) {
              reply(req.id, toolText('Nothing found for the query: ' + query));
              return;
            }

            reply(req.id, toolText(JSON.stringify({
              query: res.query,
              citations: shown.map((c) => ({
                path: c.chunk.path,
                location: c.chunk.label
                  ?? (c.chunk.page !== undefined ? `p. ${c.chunk.page}` : null),
                page: c.chunk.page ?? null,
                startSec: c.chunk.startSec ?? null,
                endSec: c.chunk.endSec ?? null,
                score: Number(c.score.toFixed(5)),
                via: c.via,
                text: c.chunk.text,
              })),
            }, null, 2)));
          } finally {
            store.close();
          }
          return;
        }

        fail(req.id, -32601, `unknown tool: ${name}`);
        return;
      }

      default:
        fail(req.id, -32601, `unknown method: ${req.method}`);
    }
  };

  // Line-by-line reading of stdin: MCP sends one JSON object per line.
  // Partial lines accumulate in a buffer — a packet can arrive cut at
  // a read boundary.
  let buffer = '';
  for await (const chunk of process.stdin) {
    buffer += new TextDecoder().decode(chunk as Uint8Array);
    const lines = buffer.split('\n');
    buffer = lines.pop() ?? '';
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      let req: Request;
      try {
        req = JSON.parse(trimmed);
      } catch {
        // There is nothing to answer an unparsed request with: the id is unknown
        continue;
      }
      try {
        await handle(req);
      } catch (e) {
        fail(req.id, -32603, (e as Error).message);
      }
    }
  }
  return 0;
}
