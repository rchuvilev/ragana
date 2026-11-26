#!/usr/bin/env bun
// Building the Claude Code plugin: bun scripts/build-plugin.ts -> dist-plugin/
//
// The format follows claude-plugin-grimoire: .claude-plugin/plugin.json,
// the binaries, the launcher. On top of that a skill and an MCP server
// are added — through them ragana becomes a tool the model invokes by
// itself.
//
// Why MCP when there is a CLI: a model should not have to parse text
// output and guess its format. MCP gives a typed contract — a question
// on the input, structured citations with coordinates on the output.

import { chmod, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import {
  TARGETS, ROOT, C, say, mb, version, ensureVendor, freshDist, compile, copy,
} from './common.ts';

const check = process.argv.includes('--check');
const all = process.argv.includes('--all');
const ver = await version();

say(`building the plugin -> dist-plugin${check ? ' (check only)' : ''}`);

if (!check) await ensureVendor();
const dist = await freshDist('dist-plugin');

// --- the binaries ---
const BINARIES: Record<string, string> = {
  'mac:intel': 'ragana-mac-intel',
  'mac:silicon': 'ragana-mac',
  win: 'ragana-win.exe',
  linux: 'ragana-linux',
};

function currentTargetId(): string {
  if (process.platform === 'win32') return 'win';
  if (process.platform === 'darwin') {
    return process.arch === 'arm64' ? 'mac:silicon' : 'mac:intel';
  }
  return 'linux';
}

let total = 0;
if (!check) {
  const ids = all ? Object.keys(TARGETS) : [currentTargetId()];
  for (const id of ids) {
    const name = BINARIES[id]!;
    console.log(C.dim(`  ${id} -> ${name}`));
    const built = await compile({ ...TARGETS[id]!, binary: name }, dist);
    if (!name.endsWith('.exe')) await chmod(built.path, 0o755);
    total += built.bytes;
  }
}

// --- the plugin manifest ---
await mkdir(join(dist, '.claude-plugin'), { recursive: true });
await Bun.write(join(dist, '.claude-plugin', 'plugin.json'), JSON.stringify({
  name: 'ragana',
  display_name: 'ragana',
  description: 'Local RAG over your documents: search with citations, page numbers and timecodes. Everything works offline.',
  version: ver,
  license: 'MIT',
  author: { name: 'HexStack', email: 'hexstack.app+support@gmail.com' },
  homepage: 'https://github.com/hexstack-apps/ragana',
  repository: 'https://github.com/hexstack-apps/ragana',
  platforms: ['darwin', 'linux', 'win32'],
  arch: ['x64', 'arm64'],
  commands: './commands/',
  skills: './skills/',
  mcpServers: './.mcp.json',
}, null, 2));

// --- the MCP server ---
// Registered through the binary itself: no separate server process is
// needed, the --mcp mode raises the stdio transport inside the very
// same executable.
await Bun.write(join(dist, '.mcp.json'), JSON.stringify({
  mcpServers: {
    ragana: {
      command: 'node',
      args: ['${CLAUDE_PLUGIN_ROOT}/launcher.js', '--mcp'],
      env: {},
    },
  },
}, null, 2));

// --- the launcher ---
await copy(join(ROOT, 'templates', 'launcher-plugin.js'), join(dist, 'launcher.js'));
await chmod(join(dist, 'launcher.js'), 0o755);

// --- the commands ---
await mkdir(join(dist, 'commands'), { recursive: true });

await Bun.write(join(dist, 'commands', 'index.md'), [
  '---',
  'description: Index the ragana documents folder',
  '---',
  '',
  'Run the indexing of the local document base:',
  '',
  '```sh',
  'node "${CLAUDE_PLUGIN_ROOT}/launcher.js" --index',
  '```',
  '',
  'Only new and changed files are indexed — the registry stores hashes.',
  'For audio and video add `--media` (transcription is slow: roughly four',
  'times the length of the recording).',
  '',
].join('\n'));

await Bun.write(join(dist, 'commands', 'search.md'), [
  '---',
  'description: Find an answer in the local ragana documents',
  'argument-hint: <question>',
  '---',
  '',
  'Find the answer to this question in the local document base: $ARGUMENTS',
  '',
  '```sh',
  'node "${CLAUDE_PLUGIN_ROOT}/launcher.js" --search "$ARGUMENTS" --json',
  '```',
  '',
  'The answer carries verbatim citations, the file path and a coordinate',
  '(a page or a timecode). Rely ONLY on those citations and name the source',
  'of each one. When there are no citations, say so instead of inventing.',
  '',
].join('\n'));

await Bun.write(join(dist, 'commands', 'status.md'), [
  '---',
  'description: The state of the ragana document base',
  '---',
  '',
  '```sh',
  'node "${CLAUDE_PLUGIN_ROOT}/launcher.js" --status --json',
  '```',
  '',
].join('\n'));

// --- the skill ---
// The skill explains to the model WHEN and HOW to use the tool: without
// it the model sees the commands but does not understand that searching
// the local base has to come before answering from memory.
await mkdir(join(dist, 'skills', 'ragana-search'), { recursive: true });
await Bun.write(join(dist, 'skills', 'ragana-search', 'SKILL.md'), [
  '---',
  'name: ragana-search',
  'description: >-',
  '  Search the user\'s personal and work documents (PDFs, scans, images,',
  '  text, audio, video) with verbatim citations and a page number or a',
  '  timecode. Use it ALWAYS when the question concerns the contents of the',
  "  user's files: contracts, policies, statements, notes, meeting records.",
  '  It works offline, the data never leaves the machine.',
  '---',
  '',
  '# Document search (ragana)',
  '',
  '## When to use it',
  '',
  'The question concerns the contents of the user\'s files — search the',
  'base instead of answering from memory. The signs: "in the contract",',
  '"per the policy", "in my notes", "what was that about", a mention of a',
  'specific document.',
  '',
  '## How',
  '',
  '```sh',
  'node "${CLAUDE_PLUGIN_ROOT}/launcher.js" --search "question" --json',
  '```',
  '',
  'The answer:',
  '',
  '```json',
  '{',
  '  "prompt": "the original question",',
  '  "query": "the expanded query",',
  '  "citations": [',
  '    { "path": "policy.pdf", "page": 3, "label": "p. 3",',
  '      "score": 0.0328, "via": "hybrid", "text": "a verbatim citation" }',
  '  ]',
  '}',
  '```',
  '',
  '## Rules for working with the result',
  '',
  '1. **Rely on the citations only.** They are verbatim — a slice of the',
  '   file, not a retelling. Do not silently pad them with general knowledge.',
  '2. **Always name the source**: the file and the coordinate (`p. 3`,',
  '   `01:05-01:30`). The user has to be able to verify it.',
  '3. **No citations — say so.** Exit codes: `3` means the index is empty',
  '   (`--index` is needed), `4` means nothing was found.',
  '4. **`[image description]`** at the start of a citation means this is a',
  "   neural retelling of a picture, not text from it. Point that out.",

  '',
  '## When the index is empty',
  '',
  'Tell the user to put files into the `ragana/knowledgebase` folder',
  '(opened with `--open`) and to run `--index`.',
  '',
  '## What the tool does not do',
  '',
  'It does not answer the question — it finds excerpts. You formulate the',
  'answer, but strictly from what was found.',
  '',
].join('\n'));

// --- UNIFICATION ACROSS AGENTS ---
//
// The plugin formats are fragmented: Claude Code expects
// .claude-plugin/ and commands/*.md, Codex and Cursor read .mcp.json or
// their own config, Continue a config.json. They all share ONE
// denominator: an MCP server over stdio. So the plugin's core is
// .mcp.json and the rest are add-ons, each pointing at the same
// launcher.js.
//
// That way one directory installs anywhere: where Claude plugins are
// understood — as a plugin, where only MCP is — as a server.

// Codex CLI / Cursor / Windsurf: the MCP configuration in their own format
await Bun.write(join(dist, 'mcp-config-examples.json'), JSON.stringify({
  _comment: 'Connection examples for agents that do not understand the Claude Code plugin format. Substitute an absolute path for <PATH>.',
  'claude-code': {
    _how: 'claude mcp add ragana -- node <PATH>/launcher.js --mcp',
    mcpServers: { ragana: { command: 'node', args: ['<PATH>/launcher.js', '--mcp'] } },
  },
  'codex-cli': {
    _how: '~/.codex/config.toml, the [mcp_servers.ragana] section',
    _toml: 'command = "node"\nargs = ["<PATH>/launcher.js", "--mcp"]',
  },
  cursor: {
    _how: '.cursor/mcp.json in the project root',
    mcpServers: { ragana: { command: 'node', args: ['<PATH>/launcher.js', '--mcp'] } },
  },
  'vscode-copilot': {
    _how: '.vscode/mcp.json',
    servers: { ragana: { type: 'stdio', command: 'node', args: ['<PATH>/launcher.js', '--mcp'] } },
  },
  'zed-continue-other': {
    _how: 'Any MCP client: the node command, the --mcp argument, the stdio transport',
    command: 'node',
    args: ['<PATH>/launcher.js', '--mcp'],
    transport: 'stdio',
  },
}, null, 2));

// The installer is copied from templates/: writing a shell script as a
// string inside TypeScript is a sure way to get an escaping bug that
// only shows up when the user runs it.
await copy(join(ROOT, 'templates', 'install.sh'), join(dist, 'install.sh'));
await chmod(join(dist, 'install.sh'), 0o755);

// AGENTS.md is the convention Codex and a number of other agents read.
// It repeats the essence of the skill: the tool is useless if the agent
// does not know when to use it.
await Bun.write(join(dist, 'AGENTS.md'), [
  '# ragana — search over the user\'s documents',
  '',
  'A local document base with verbatim citations. Works offline.',
  '',
  '## When to reach for it',
  '',
  'The question concerns the contents of the user\'s files — search the',
  'base instead of answering from memory. The signs: "in the contract",',
  '"per the policy", "in my notes", "what was that about", a mention of a',
  'specific document.',
  '',
  '## How',
  '',
  'Through MCP: the `search_documents` tool, the `query` argument.',
  'Or directly: `node launcher.js --search "question" --json`',
  '',
  '## Rules',
  '',
  '1. The citations are verbatim — a slice of the file. Do not silently pad them.',
  '2. Always name the file and the coordinate (`p. 3`, `01:05-01:30`).',
  '3. No citations — say so plainly. Code 3 = the index is empty, 4 = nothing found.',
  '4. `[image description]` means a neural retelling of a picture, not',
  '   text from it. Point that out.',
  '',
].join('\n'));

// --- the documentation ---
await Bun.write(join(dist, 'README.md'), [
  '# ragana — the Claude Code plugin',
  '',
  'Local document search with citations. Nothing leaves the machine.',
  '',
  '## Installation',
  '',
  '```sh',
  'claude plugin marketplace add hexstack-apps/ragana',
  'claude plugin install ragana',
  '```',
  '',
  '## Commands',
  '',
  '| command | action |',
  '|---|---|',
  '| `/ragana:index` | index the changes |',
  '| `/ragana:search <question>` | find with citations |',
  '| `/ragana:status` | the state of the base |',
  '',
  'Plus the `ragana-search` skill — Claude reaches for the base itself',
  'when a question concerns your files.',
  '',
  '## MCP',
  '',
  'It registers the `ragana` server with a typed contract: a question on',
  'the input, citations with coordinates on the output. That is more',
  'reliable than parsing text output.',
  '',
].join('\n'));

// --- checking the contents ---
const required = [
  // the core: understood by every MCP client
  '.mcp.json', 'launcher.js', 'install.sh', 'mcp-config-examples.json',
  // the Claude Code add-on
  '.claude-plugin/plugin.json',
  'commands/index.md', 'commands/search.md', 'commands/status.md',
  'skills/ragana-search/SKILL.md',
  // the convention for Codex and the rest
  'AGENTS.md', 'README.md',
];
let missing = 0;
for (const f of required) {
  if (!(await Bun.file(join(dist, f)).exists())) {
    console.log(C.r(`  missing file: ${f}`));
    missing++;
  }
}

if (missing > 0) {
  console.log(C.r(`\nthe contents are incomplete: ${missing} files missing`));
  process.exit(1);
}

console.log(C.g(`\ndone: dist-plugin/ (${required.length} files${total ? `, binaries ${mb(total)}` : ''})`));
if (check) console.log(C.dim('  the binaries were not built (--check)'));
else if (!all) console.log(C.dim('  for every platform: --all'));
