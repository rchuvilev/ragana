#!/usr/bin/env node
// The npx entry point: node starts it, bun runs the program.
//
// WHY A RELAY AND NOT A BINARY: the package used to carry four compiled
// executables of ~520 MB each. bun is the only runtime for shipped code
// anyway (bun:sqlite, Bun.$, `import … with { type: 'file' }`), so the
// package now ships the sources and lets npm install the right platform
// build of bun — a few hundred KB instead of half a gigabyte. The model
// arrives on the first command that needs it (113 MB, once).
//
// 🔴 ESM and not CommonJS: with "type":"module" in the package.json
// next to it, a .js file is treated as an ES module and require fails
// with 'require is not defined in ES module scope'. Caught by running
// the plugin from its own folder.
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const HERE = dirname(fileURLToPath(import.meta.url));
/** The package root: this file sits in src/cli/, node_modules does not. */
const ROOT = join(HERE, '..', '..');

/**
 * Where bun ended up.
 *
 * resolve() first, because it is the only method that survives every
 * hoisting layout npm can produce. The explicit paths are the fallback
 * for installs where the package manager hides package.json behind an
 * exports map. The file is called bun.exe on every platform — that is
 * the bun package's own quirk, not a Windows check.
 */
function findBun() {
  const require = createRequire(import.meta.url);
  try {
    return join(dirname(require.resolve('bun/package.json')), 'bin', 'bun.exe');
  } catch { /* fall through to the explicit paths */ }
  return [
    join(ROOT, 'node_modules', 'bun', 'bin', 'bun.exe'),
    join(ROOT, '..', 'bun', 'bin', 'bun.exe'),
    join(ROOT, 'node_modules', '.bin', 'bun'),
    join(ROOT, '..', '.bin', 'bun'),
  ].find(existsSync);
}

const bun = findBun();
if (!bun || !existsSync(bun)) {
  console.error('ragana: bun was not found next to the package.');
  console.error('It is a dependency, so this usually means the install was');
  console.error('partial — try: npm install -g ragana --force');
  process.exit(1);
}

const entry = join(HERE, 'main.ts');
if (!existsSync(entry)) {
  console.error(`ragana: the sources are missing (expected ${entry})`);
  process.exit(1);
}

const child = spawn(bun, ['run', entry, ...process.argv.slice(2)], { stdio: 'inherit' });
child.on('error', (err) => {
  console.error('ragana: could not start:', err.message);
  process.exit(1);
});
child.on('exit', (code, signal) => {
  // A signalled child has no exit code; 130 is the project's "stopped at
  // your request", which is what Esc and Ctrl+C mean here.
  if (signal) process.exit(signal === 'SIGINT' || signal === 'SIGTERM' ? 130 : 1);
  process.exit(code ?? 0);
});
