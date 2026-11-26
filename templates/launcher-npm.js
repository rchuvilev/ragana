#!/usr/bin/env node
// Picks the ragana binary for the current platform and runs it.
//
// 🔴 ESM and not CommonJS: with "type":"module" in the package.json
// next to it, a .js file is treated as an ES module and require fails
// with 'require is not defined in ES module scope'. Caught by running
// the plugin from its own folder.
import { spawn } from 'node:child_process';
import { existsSync, chmodSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));

const BINARIES = {
  'darwin-x64':   'ragana-darwin-x64',
  'darwin-arm64': 'ragana-darwin-arm64',
  'linux-x64':    'ragana-linux-x64',
  'linux-arm64':  'ragana-linux-x64',
  'win32-x64':    'ragana-win32-x64.exe',
};

const key = `${process.platform}-${process.arch}`;
const name = BINARIES[key];

if (!name) {
  console.error(`ragana: the ${key} platform is not supported`);
  console.error('supported: ' + Object.keys(BINARIES).join(', '));
  process.exit(1);
}

const bin = join(HERE, 'bin', name);

if (!existsSync(bin)) {
  // A common case: the package was built for one platform and is being
  // installed on another. We say so directly instead of crashing with
  // an ENOENT out of spawn.
  console.error(`ragana: there is no binary for ${key}`);
  console.error(`expected file: ${bin}`);
  console.error('download a build: https://github.com/hexstack-apps/ragana/releases');
  process.exit(1);
}

// npm and archivers lose the executable bit on some systems
if (process.platform !== 'win32') {
  try { chmodSync(bin, 0o755); } catch { /* already executable */ }
}

const child = spawn(bin, process.argv.slice(2), { stdio: 'inherit' });
child.on('error', (err) => {
  console.error('ragana: could not start:', err.message);
  process.exit(1);
});
child.on('exit', (code) => process.exit(code ?? 0));
