// The MCP server: JSON-RPC 2.0 over HTTP, served by Bun itself.
//
// 🔴 WHY NO SDK. `@modelcontextprotocol/sdk` was installed first and
// then removed: it pulls 17 direct dependencies — express, hono, jose,
// ajv, cors, a whole OAuth stack — and took this package from 76
// installed packages to 162. Streamable HTTP is JSON-RPC over POST, and
// `Bun.serve` is already a dependency because the CLI runs on Bun. The
// SDK would have been the single largest thing in the package, for a
// request handler that fits on a screen.
//
// 🔴 WHAT THIS COVERS THAT THE HOOK TESTS DO NOT. The hook is one
// process that prints a block and exits. This is a SERVER: it holds a
// port, answers a handshake, survives a bad request, and must not die
// on one. Those are the failures that leave a user with a client that
// says "disconnected" and no reason why.

import { test, expect, describe, afterEach } from 'bun:test';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ensureWorkspace } from '../src/cli/workspace.ts';
import { runIndex } from '../src/cli/indexer.ts';
import { startMcpServer, type McpServerHandle } from '../src/mcp-server/mcp.ts';
import { stubEmbedder } from './fixtures.ts';

let running: McpServerHandle | null = null;
afterEach(() => { running?.stop(); running = null; });

/** A workspace with one indexed document, and a server in front of it. */
const serve = async (): Promise<{ url: string; handle: McpServerHandle }> => {
  const dir = await mkdtemp(join(tmpdir(), 'ragana-mcp-'));
  const { layout } = await ensureWorkspace(dir, 'default');
  await writeFile(join(layout.docsDir, 'policy.md'),
    '# Motor policy v3-2024\n\nThe deductible is 500 euro per claim.\n');

  // 🔴 INDEXED ON PURPOSE. The first version of this helper wrote the
  // file and started the server, and `tools/call` answered "no passage
  // answers that" — correctly, because nothing had been indexed. The
  // test was wrong, not the server: an empty base IS no answer. Without
  // this line every search assertion here would have been testing the
  // empty-index path while claiming to test retrieval.
  await runIndex(layout, stubEmbedder(), { media: 'skip' });

  const handle = await startMcpServer({
    layout,
    port: 0,                 // the OS picks a free one: tests must not fight over a number
    makeEmbedder: async () => stubEmbedder(),
  });
  running = handle;
  return { url: `http://127.0.0.1:${handle.port}/mcp`, handle };
};

const rpc = async (url: string, body: unknown): Promise<any> => {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  return { status: res.status, json: await res.json().catch(() => null) };
};

describe('the MCP server', () => {
  test('initialize answers with a protocol version and the server name', async () => {
    const { url } = await serve();
    const { status, json } = await rpc(url, {
      jsonrpc: '2.0', id: 1, method: 'initialize',
      params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } },
    });
    expect(status).toBe(200);
    expect(json.jsonrpc).toBe('2.0');
    expect(json.id).toBe(1);
    expect(json.result.serverInfo.name).toBe('ragana');
    expect(json.result.protocolVersion).toBeTruthy();
    expect(json.result.capabilities.tools).toBeTruthy();
  });

  test('tools/list names the search tool and describes its input', async () => {
    const { url } = await serve();
    const { json } = await rpc(url, { jsonrpc: '2.0', id: 2, method: 'tools/list' });
    const names = json.result.tools.map((t: { name: string }) => t.name);
    expect(names).toContain('ragana_search');
    const tool = json.result.tools.find((t: { name: string }) => t.name === 'ragana_search');
    expect(tool.inputSchema.properties.query).toBeTruthy();
    expect(tool.inputSchema.required).toContain('query');
  });

  test('🔴 tools/call actually searches the index, and cites the document', async () => {
    // The point of the whole server. A handshake that works while the
    // search returns nothing would pass every other test here.
    const { url } = await serve();
    await rpc(url, { jsonrpc: '2.0', id: 1, method: 'initialize', params: {} });
    const { json } = await rpc(url, {
      jsonrpc: '2.0', id: 3, method: 'tools/call',
      params: { name: 'ragana_search', arguments: { query: 'what is the deductible' } },
    });
    const text = json.result.content.map((c: { text: string }) => c.text).join('\n');
    expect(text).toContain('500 euro');
    expect(text).toContain('policy.md');
    expect(json.result.isError).toBeFalsy();
  });

  test('🔴 a notification gets no response at all, per JSON-RPC', async () => {
    // `notifications/initialized` has no `id`, and answering it is a
    // protocol violation that real clients log as a stray response.
    const { url } = await serve();
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }),
    });
    expect(res.status).toBe(202);
    expect((await res.text()).trim()).toBe('');
  });

  test('🔴 an unknown method is an error OBJECT, not a dropped connection', async () => {
    const { url } = await serve();
    const { status, json } = await rpc(url, { jsonrpc: '2.0', id: 4, method: 'does/not/exist' });
    expect(status).toBe(200);
    expect(json.error.code).toBe(-32601);
    expect(json.id).toBe(4);
  });

  test('🔴 malformed JSON does not kill the server', async () => {
    // A client that sends garbage must cost the request, not the port.
    // A server that dies here looks like "ragana keeps disconnecting".
    const { url } = await serve();
    const bad = await fetch(url, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{not json',
    });
    expect((await bad.json()).error.code).toBe(-32700);

    // the positive control: it still answers afterwards
    const { json } = await rpc(url, { jsonrpc: '2.0', id: 5, method: 'tools/list' });
    expect(json.result.tools.length).toBeGreaterThan(0);
  });

  test('🔴 a search that errors is reported as a tool error, not a crash', async () => {
    const { url } = await serve();
    const { json } = await rpc(url, {
      jsonrpc: '2.0', id: 6, method: 'tools/call',
      params: { name: 'no_such_tool', arguments: {} },
    });
    expect(json.error ?? json.result.isError).toBeTruthy();
  });

  test('🔴 the model is warmed up in the background, not on the first call', async () => {
    // Measured against the published 1.2.4 on an 81-file base: the
    // FIRST tools/call took 9.59 s and the second 0.22 s — 43x, and the
    // first is the one a client sees. `startMcpServer` now kicks off
    // the load as soon as it has the port, so the wait happens while
    // nobody is asking.
    //
    // The assertion is on the PROMISE the server exposes, not on a
    // timing: a stopwatch here would be a flake on a loaded machine.
    const dir = await mkdtemp(join(tmpdir(), 'ragana-warm-'));
    const { layout } = await ensureWorkspace(dir, 'default');
    let loads = 0;
    const handle = await startMcpServer({
      layout, port: 0,
      makeEmbedder: async () => { loads += 1; return stubEmbedder(); },
    });
    running = handle;

    await handle.ready;
    expect(loads).toBe(1);

    // And the search does NOT load it a second time: one model per
    // server, which is the reason the session is held open at all.
    await fetch(`http://127.0.0.1:${handle.port}/mcp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0', id: 1, method: 'tools/call',
        params: { name: 'ragana_search', arguments: { query: 'anything' } },
      }),
    });
    expect(loads).toBe(1);
  });

  test('stop() releases the port', async () => {
    const { handle, url } = await serve();
    const port = handle.port;
    handle.stop();
    running = null;
    // Binding it again is the proof: a leaked listener would refuse.
    const second = await startMcpServer({
      layout: (await ensureWorkspace(await mkdtemp(join(tmpdir(), 'ragana-mcp2-')), 'default')).layout,
      port,
      makeEmbedder: async () => stubEmbedder(),
    });
    expect(second.port).toBe(port);
    second.stop();
    expect(url).toContain(String(port));
  });
});
