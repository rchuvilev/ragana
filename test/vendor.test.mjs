// tools/vendor.sh on a BusyBox userland.
//
// 🔴 THE BUG THIS GUARDS: `tar -xzf p.tgz -C "$TMP" package/dist/esm`
// asks for a member called `package/dist/esm`. GNU tar treats that as a
// prefix and extracts the subtree; BusyBox tar matches member names
// literally, and **npm tarballs carry no directory entries at all** —
// measured: 0 of them in onnxruntime-common's 85-file archive, against
// 3 in a locally created one. So the name matches nothing, BusyBox
// prints "package/dist/esm: not found in archive" and exits 1 — WHILE
// STILL EXTRACTING all 85 files, because the prefix does match their
// paths. Under `set -e` that killed --setup after the 471 MB of models
// had already downloaded, so the product did not install at all on
// Alpine, Android or any BusyBox image.
// Measured 2026-12-25, Alpine aarch64, busybox tar 1.37.0.
//
// 🔴 A LOCALLY BUILT ARCHIVE DOES NOT REPRODUCE IT: `tar -czf` writes
// directory entries, BusyBox then finds the member and exits 0. The
// premise test below therefore strips them, or it would pass for the
// wrong reason and guard nothing.
//
// The fix must therefore judge the extraction BY ITS RESULT (is
// index.js on disk?) and not by tar's exit code.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';

const sh = readFileSync(new URL('../tools/vendor.sh', import.meta.url), 'utf8');

test('the tarball extraction does not trust tar exit code alone', () => {
  const line = sh.split('\n').find((l) => l.includes('tar -xzf') && l.includes('p.tgz'));
  assert.ok(line, 'the onnxruntime-common tarball is still fetched and extracted');
  assert.ok(
    !/tar -xzf[^|&\n]*package\/dist\/esm\s*$/.test(line.trim()),
    'a bare `tar ... package/dist/esm` exits 1 on BusyBox under set -e',
  );
  assert.match(
    sh,
    /\[ -f "\$SRC" \]|\[ -f "\$TMP\/package\/dist\/esm\/index\.js" \]/,
    'extraction is verified by the presence of index.js, not by $?',
  );
});

test('busybox tar really does fail on a directory member (the premise)', (t) => {
  let out;
  try {
    out = execFileSync('tar', ['--version'], { encoding: 'utf8' });
  } catch {
    return t.skip('no tar');
  }
  if (!/busybox/i.test(out)) return t.skip('not BusyBox tar — the bug does not apply');
  // The premise, reproduced the way npm actually ships: FILES ONLY, no
  // directory entries (`--no-recursion` with an explicit file list), which
  // is what makes the member name unmatchable.
  const tmp = execFileSync('mktemp', ['-d'], { encoding: 'utf8' }).trim();
  execFileSync('sh', ['-c',
    `mkdir -p ${tmp}/src/package/dist/esm && echo x > ${tmp}/src/package/dist/esm/index.js && ` +
    `cd ${tmp}/src && tar -czf ${tmp}/p.tgz --no-recursion package/dist/esm/index.js`]);
  const entries = execFileSync('tar', ['-tzf', `${tmp}/p.tgz`], { encoding: 'utf8' }).trim().split('\n');
  assert.deepEqual(entries, ['package/dist/esm/index.js'], 'no directory entries, as in an npm tarball');
  let code = 0;
  try {
    execFileSync('tar', ['-xzf', `${tmp}/p.tgz`, '-C', tmp, 'package/dist/esm'], { stdio: 'pipe' });
  } catch (e) { code = /** @type {{ status: number }} */ (e).status; }
  assert.equal(code, 1, 'BusyBox tar exits 1 for a directory member — this is why the guard exists');
  assert.ok(readFileSync(`${tmp}/package/dist/esm/index.js`, 'utf8'), 'yet it DID extract the files');
});
