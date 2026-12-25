// `--install claude` must REPOINT a hook left by another installation.
//
// 🔴 THE BUG THIS GUARDS. `ourHook` recognised our own hook two ways:
// by the absolute `src` directory of the installation DOING the
// install, or by the bare word `ragana` delimited by whitespace or
// quotes. An npx installation satisfies neither: its path is
// `<prefix>/node_modules/ragana/src/cli/main.ts`, a different `src`
// than the one reinstalling, and the word `ragana` there is surrounded
// by slashes, not spaces. So the cleaning pass classified it as
// somebody else's hook, left it in place, and `present` stayed false —
// meaning a SECOND hook was appended while the first kept running
// against a path that may no longer exist.
//
// Measured 2026-12-25: installed from /tmp/ragn, reinstalled from
// /var/minis/shared/ragana. The run reported "installed: ... (updated)"
// and settings.json still held only the /tmp command — a success
// message that proved nothing, which is exactly the failure mode a
// silent hook hides.
import { test } from 'bun:test';
import assert from 'node:assert/strict';
import { ourHook } from '../src/cli/install.ts';

const NPX = '/tmp/ragn/node_modules/bun/bin/bun run'
  + ' /tmp/ragn/node_modules/ragana/src/cli/main.ts --hook --project default --home /tmp/ragn/home';

test('a hook from another ragana installation is recognised as ours', () => {
  assert.equal(ourHook(NPX), true, 'an npx install path must not read as a stranger');
});

test('a global/PATH install is still recognised', () => {
  assert.equal(ourHook('ragana --hook --project default'), true);
});

test('a hook without --hook is not ours, whatever the path', () => {
  assert.equal(
    ourHook('/tmp/ragn/node_modules/ragana/src/cli/main.ts --status'),
    false,
    'only the prompt hook may be rewritten',
  );
});

test("somebody else's hook that merely mentions the word is left alone", () => {
  // The negative control. Without it this guard could be satisfied by
  // `return true`, which would have us deleting other people's hooks.
  assert.equal(ourHook('/usr/bin/my-own-tool --hook --note ragana-ish'), false);
  assert.equal(ourHook('/opt/raganabilia/bin/thing --hook'), false);
});
