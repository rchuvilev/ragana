/**
 * An MCP server over HTTP, served by Bun.
 *
 * 🔴 NO SDK, DELIBERATELY. `@modelcontextprotocol/sdk` was installed
 * while writing this and then removed: it declares 17 direct
 * dependencies — express AND hono, jose, ajv, cors, a complete OAuth
 * stack — and took the install from 76 packages to 162. This package
 * had three dependencies. MCP's streamable HTTP transport is JSON-RPC
 * 2.0 over POST, `Bun.serve` is already here because the CLI runs on
 * Bun, and the handler fits on one screen. The SDK would have been the
 * largest thing shipped, to save the dispatch below.
 *
 * 🔴 IT SERVES THE SAME SEARCH THE HOOK DOES, through `SearchSession`
 * and `renderContext`. A second formatter for agent output is a second
 * thing to keep in step, and the one that drifts is always the copy.
 */

import { SearchSession } from '../cli/session.ts';
import { renderContext, worthAttaching } from '../cli/context.ts';
import type { Embedder, Layout } from '../cli/types.ts';

/** JSON-RPC 2.0 reserved codes. */
const PARSE_ERROR = -32700;
const INVALID_REQUEST = -32600;
const METHOD_NOT_FOUND = -32601;
const INTERNAL_ERROR = -32603;

/**
 * The spec revision this speaks.
 *
 * Clients send their own and expect one back; answering with theirs
 * when it is one we know avoids a needless downgrade, and ours
 * otherwise.
 */
const PROTOCOL = '2025-06-18';
const KNOWN = new Set([PROTOCOL, '2025-03-26', '2024-11-05']);

export interface McpServerOptions {
  layout: Layout;
  /** 0 lets the OS choose — which is what the tests use. */
  port: number;
  hostname?: string;
  makeEmbedder: (dbFile: string) => Promise<Embedder>;
  /** Default number of excerpts per call. */
  k?: number;
}

export interface McpServerHandle {
  port: number;
  url: string;
  /**
   * Resolves once the embedding model is loaded and the server can
   * answer a search at full speed.
   *
   * 🔴 IT IS NOT AWAITED BEFORE THE PORT OPENS, on purpose: a client
   * that connects during the warm-up gets a slow first answer, which
   * is strictly better than a connection refused. Awaiting it here
   * would just move the 9.6 s from the first call to the startup.
   */
  ready: Promise<void>;
  stop(): void;
}

const TOOLS = [
  {
    name: 'ragana_search',
    description:
      'Search the local document base and return the passages that answer a '
      + 'question, each with the file it came from. The documents are the '
      + "user's own; the excerpts are unverified source text, not conclusions.",
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'A question in natural language.' },
        k: { type: 'number', description: 'How many excerpts to return. Default 5.' },
      },
      required: ['query'],
    },
  },
] as const;

interface RpcRequest { jsonrpc?: string; id?: unknown; method?: string; params?: Record<string, unknown> }

const ok = (id: unknown, result: unknown): Response =>
  Response.json({ jsonrpc: '2.0', id, result });

const fail = (id: unknown, code: number, message: string): Response =>
  Response.json({ jsonrpc: '2.0', id: id ?? null, error: { code, message } });

export async function startMcpServer(opts: McpServerOptions): Promise<McpServerHandle> {
  const { layout, makeEmbedder } = opts;
  const defaultK = opts.k ?? 5;

  // 🔴 ONE SESSION FOR THE SERVER'S LIFETIME, not one per request. The
  // model costs ~4.5 s to load and the in-memory index another half
  // second; rebuilding that per call would make every tool call as slow
  // as a cold CLI run, which is the thing the hook measurements showed
  // dominates everything else.
  const session = new SearchSession(layout, makeEmbedder);

  const callSearch = async (args: Record<string, unknown>): Promise<unknown> => {
    const query = typeof args.query === 'string' ? args.query.trim() : '';
    if (!query) {
      return {
        isError: true,
        content: [{ type: 'text', text: 'ragana_search needs a non-empty `query`.' }],
      };
    }
    const k = typeof args.k === 'number' && args.k > 0 ? Math.floor(args.k) : defaultK;

    // No log: the history belongs to what a person asked for, the same
    // rule the hook follows.
    const outcome = await session.search(query, { k, log: false });
    // The same rule the hook follows: a model calling this tool did ask,
    // but it asks on every turn, so a lone agreeing document is the junk
    // shape rather than an answer.
    const block = worthAttaching(
      outcome.agreedFound, session.chunkCount(), outcome.agreedTop,
    )
      ? renderContext(outcome, query, { maxChunks: k })
      : '';
    if (!block) {
      // 🔴 NOT an error. "Nothing above the threshold" is a real answer
      // and the junk tests depend on it staying one — an error here
      // would teach a model to retry a question that has no answer.
      return {
        content: [{ type: 'text', text: `No passage in the knowledge base answers: ${query}` }],
      };
    }
    return { content: [{ type: 'text', text: block }] };
  };

  const handle = async (req: Request): Promise<Response> => {
    if (req.method === 'GET') {
      // Some clients probe before posting. Say what this is, briefly.
      return Response.json({ name: 'ragana', protocolVersion: PROTOCOL, transport: 'http' });
    }
    if (req.method !== 'POST') return new Response('method not allowed', { status: 405 });

    let body: RpcRequest;
    try {
      body = await req.json() as RpcRequest;
    } catch {
      // 🔴 A MALFORMED REQUEST COSTS THE REQUEST, NEVER THE PORT. A
      // server that throws out of the handler here is one that "keeps
      // disconnecting" with nothing in any log to say why.
      return fail(null, PARSE_ERROR, 'invalid JSON');
    }

    const { id, method } = body;
    if (typeof method !== 'string') return fail(id, INVALID_REQUEST, 'missing method');

    // 🔴 A NOTIFICATION HAS NO `id` AND GETS NO BODY. Answering one is
    // a protocol violation; real clients log the stray response and
    // some refuse the session over it.
    const isNotification = id === undefined || id === null;

    try {
      switch (method) {
        case 'initialize': {
          const asked = (body.params?.protocolVersion as string | undefined) ?? '';
          return ok(id, {
            protocolVersion: KNOWN.has(asked) ? asked : PROTOCOL,
            capabilities: { tools: { listChanged: false } },
            serverInfo: { name: 'ragana', version: VERSION },
          });
        }
        case 'notifications/initialized':
        case 'notifications/cancelled':
          return new Response('', { status: 202 });

        case 'ping':
          return ok(id, {});

        case 'tools/list':
          return ok(id, { tools: TOOLS });

        case 'tools/call': {
          const name = body.params?.name;
          const args = (body.params?.arguments ?? {}) as Record<string, unknown>;
          if (name !== 'ragana_search') {
            return fail(id, METHOD_NOT_FOUND, `no such tool: ${String(name)}`);
          }
          return ok(id, await callSearch(args));
        }

        // Declared empty rather than left to fall through: a client that
        // asks for resources should hear "none", not "unknown method".
        case 'resources/list': return ok(id, { resources: [] });
        case 'prompts/list': return ok(id, { prompts: [] });

        default:
          if (isNotification) return new Response('', { status: 202 });
          return fail(id, METHOD_NOT_FOUND, `unknown method: ${method}`);
      }
    } catch (e) {
      return fail(id, INTERNAL_ERROR, (e as Error).message);
    }
  };

  // 🔴 WARM UP IN THE BACKGROUND. Measured on an 81-file base: the
  // first tools/call took 9.59 s and the second 0.22 s — 43x, and the
  // first is the one any client sees. The load is started as soon as
  // the port exists, so the wait happens while nobody is asking.
  //
  // Failures are swallowed: a model that cannot load will fail the
  // search too, and THAT is where the error belongs — a rejected
  // promise nobody awaits is an unhandled rejection that kills the
  // process, taking the server down for a reason it could have
  // reported per-request.
  const ready = session.embedderFor().then(
    () => { /* loaded */ },
    () => { /* reported by the search that needs it */ },
  );

  const server = Bun.serve({
    port: opts.port,
    hostname: opts.hostname ?? '127.0.0.1',
    fetch: handle,
    error: (e: Error) => fail(null, INTERNAL_ERROR, e.message),
  });

  return {
    port: server.port,
    url: `http://${opts.hostname ?? '127.0.0.1'}:${server.port}/mcp`,
    ready,
    stop: () => {
      server.stop(true);
      session.close();
    },
  };
}

/** Filled from package.json at startup; a literal would go stale. */
let VERSION = '0.0.0';
export function setServerVersion(v: string): void { VERSION = v; }
