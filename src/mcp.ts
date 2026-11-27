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

import { SearchSession } from './session.ts';
import type { Layout } from './workspace.ts';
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

/**
 * @param layout the project's workspace — passed in rather than
 *   resolved here, so --project and --home reach MCP as well. Earlier
 *   this function read RAGANA_HOME on its own and silently ignored both
 *   flags.
 */
export async function runMcp(
  layout: Layout, makeEmbedder: (db: string) => Promise<Embedder>,
): Promise<number> {
  // 🔴 THE INDEX USED TO BE REBUILT ON EVERY tools/call — 812 ms of
  // model loading plus 490 ms of vector reading per query, measured.
  // An MCP server is long-lived by nature, so one session serves the
  // whole conversation and rebuilds only when the indexer stamps a new
  // generation. This is the reuse a daemon would have given, without a
  // daemon: the process is already resident because the client holds
  // it open.
  const session = new SearchSession(layout, makeEmbedder);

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
          const { RagStore } = await import('./store.ts');
          const store = new RagStore(layout.dbFile, 384);
          try {
            reply(req.id, toolText(JSON.stringify({
              project: layout.project,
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

          if (session.chunkCount() === 0) {
            // An honest statement of the cause instead of an empty
            // result: the model has to tell the user what to do.
            reply(req.id, toolText(
              'The database is empty. Put documents into ' + layout.docsDir
              + ' and run the indexing (ragana --index).', true,
            ));
            return;
          }

          const limit = Math.min(20, Math.max(1, Number(args.limit ?? 5)));
          const res = await session.search(query, {
            k: limit,
            ...(typeof args.mode === 'string' ? { mode: args.mode as never } : {}),
          });
          if (res.citations.length === 0) {
            reply(req.id, toolText('Nothing found for the query: ' + query));
            return;
          }
          reply(req.id, toolText(JSON.stringify({
            query,
            project: res.project,
            citations: res.citations.map((c) => ({
              path: c.path,
              location: c.label ?? (c.page !== null ? `p. ${c.page}` : null),
              page: c.page,
              startSec: c.startSec,
              endSec: c.endSec,
              score: c.score,
              via: c.via,
              text: c.text,
            })),
          }, null, 2)));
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
