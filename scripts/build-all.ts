#!/usr/bin/env bun
// Builds everything that is possible on the current machine.
//
// Cross-building the binaries works: Bun downloads the runtime for the
// target platform. But the Windows icon is embedded only WHEN BUILDING
// ON WINDOWS, and the .app bundle is signed only on macOS — this is
// reported as it goes instead of being hushed up.

import { C, say, mb, ROOT } from './common.ts';
import { join } from 'node:path';

const STEPS: Array<[string, string[]]> = [
  ['mac:intel', ['scripts/build-desktop.ts', 'mac:intel']],
  ['mac:silicon', ['scripts/build-desktop.ts', 'mac:silicon']],
  ['win', ['scripts/build-desktop.ts', 'win']],
  ['linux', ['scripts/build-desktop.ts', 'linux']],
  ['webpage', ['scripts/build-webpage.ts']],
  ['npm', ['scripts/build-npm.ts']],
  ['plugin', ['scripts/build-plugin.ts']],
];

const only = process.argv.slice(2).filter((a) => !a.startsWith('--'));
const steps = only.length > 0
  ? STEPS.filter(([id]) => only.includes(id))
  : STEPS;

const results: Array<{ id: string; ok: boolean; note: string }> = [];

for (const [id, args] of steps) {
  say(`\n=== ${id}`);
  const t0 = Date.now();
  const proc = Bun.spawn(['bun', ...args], {
    cwd: ROOT, stdout: 'inherit', stderr: 'inherit',
  });
  const code = await proc.exited;
  const secs = ((Date.now() - t0) / 1000).toFixed(1);
  results.push({
    id, ok: code === 0,
    note: code === 0 ? `${secs} s` : `code ${code}`,
  });
}

console.log(C.b('\n=== summary'));
let failed = 0;
for (const r of results) {
  const mark = r.ok ? C.g('✓') : C.r('✗');
  console.log(`  ${mark} ${r.id.padEnd(14)} ${r.note}`);
  if (!r.ok) failed++;
}

// A size summary: it is useful to see at once whether a build has bloated
const dists = [
  'dist-mac-intel', 'dist-mac-silicon', 'dist-win', 'dist-linux',
  'dist-webpage', 'dist-npm', 'dist-plugin',
];
console.log(C.b('\n=== folders'));
for (const d of dists) {
  const proc = Bun.spawnSync(['du', '-sb', join(ROOT, d)]);
  if (proc.exitCode !== 0) continue;
  const bytes = Number(proc.stdout.toString().split('\t')[0] ?? 0);
  if (bytes > 0) console.log(`  ${d.padEnd(20)} ${mb(bytes)}`);
}

if (failed > 0) {
  console.log(C.r(`\ntargets that failed: ${failed}`));
  process.exit(1);
}
console.log(C.g('\nevery target built'));
