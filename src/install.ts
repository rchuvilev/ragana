// Wiring ragana into Claude Code.
//
// TWO HALVES, and they answer different questions:
//   the hook   attaches excerpts to every prompt, catching what the
//              model would never have thought to look for
//   the skill  tells the model WHEN to search on its own, in its own
//              words — which is the only way a command ("run the
//              tests") can be told from a question
//
// 🔴 NO RETRIEVAL STATISTIC SEPARATES THE TWO. Measured on a real base:
// "закоммить изменения и запушь ветку" scores 0.0323 while a genuine
// question about code review scores 0.0318 — RRF saturates at
// 1/61 + 1/61 for anything both arms rank first, whatever it was
// about. The distinction lives in the user's intent, so only something
// that reads the prompt can make it. Hence a skill rather than another
// threshold.
//
// The settings file belongs to the user and usually already has
// content, so it is MERGED rather than written: an installer that
// overwrites somebody's settings is remembered for years.

import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
// Embedded, not read from the repository: in a compiled binary there is
// no templates/ next to the executable. The same mechanism carries the
// model — see src/assets.ts.
import skillTemplate from '../templates/skill-ragana-search.md' with { type: 'file' };

interface HookEntry { type: 'command'; command: string; timeout?: number }
interface HookMatcher { matcher?: string; hooks: HookEntry[] }

/**
 * The command line that re-runs this program.
 *
 * An absolute path, never the bare name: a hook runs with the editor's
 * environment, not a login shell's, so a PATH lookup would fail
 * silently — which for a hook means no context and no explanation.
 */
export function selfCommand(): string {
  const exec = process.execPath;
  return /[\\/]bun(\.exe)?$/.test(exec)
    ? `${exec} run ${new URL('./main.ts', import.meta.url).pathname}`
    : exec;
}

/** The skill's text with the call spelled out for this installation. */
export async function skillText(command: string): Promise<string> {
  return (await Bun.file(skillTemplate).text()).replaceAll('{{RAGANA}}', command);
}

export interface InstallResult {
  settingsFile: string;
  skillFile: string;
  /** What was added; empty when everything was already in place. */
  added: string[];
}

export async function installClaude(
  opts: { dir: string; project: string; command: string; home?: string },
): Promise<InstallResult> {
  const claudeDir = join(opts.dir, '.claude');
  const settingsFile = join(claudeDir, 'settings.json');
  await mkdir(claudeDir, { recursive: true });

  let settings: Record<string, unknown> = {};
  try {
    const parsed = JSON.parse(await readFile(settingsFile, 'utf8')) as unknown;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      settings = parsed as Record<string, unknown>;
    }
  } catch { /* no file yet, or not ours to understand */ }

  const hooks = (settings.hooks ??= {}) as Record<string, HookMatcher[]>;
  const added: string[] = [];
  const where = opts.home ? ` --home ${opts.home}` : '';
  const scoped = `${opts.command} --project ${opts.project}${where}`;

  // The timeout is in seconds and generous on purpose: the search runs
  // in the hook's own process and takes ~1.4 s on a base of twenty
  // thousand chunks — 5 s would be cutting it fine on a cold
  // filesystem, and a hook killed mid-run just means no context.
  const hookCommand = `${opts.command} --hook --project ${opts.project}${where}`;
  const list = (hooks.UserPromptSubmit ??= []);
  // Idempotent: reinstalling must not stack three copies of the hook,
  // which would triple the block attached to every prompt.
  if (!list.some((m) => m.hooks?.some((h) => h.command === hookCommand))) {
    list.push({ hooks: [{ type: 'command', command: hookCommand, timeout: 15 }] });
    added.push('UserPromptSubmit hook');
  }
  await writeFile(settingsFile, JSON.stringify(settings, null, 2) + '\n', 'utf8');

  // The skill is rewritten every time rather than merged: it is ours,
  // it has no user content in it, and a stale copy would teach the
  // model a call that no longer exists.
  const skillDir = join(claudeDir, 'skills', 'ragana-search');
  const skillFile = join(skillDir, 'SKILL.md');
  await mkdir(skillDir, { recursive: true });
  const text = await skillText(scoped);
  const existing = await Bun.file(skillFile).exists()
    ? await Bun.file(skillFile).text()
    : null;
  if (existing !== text) {
    await writeFile(skillFile, text, 'utf8');
    added.push(existing === null ? 'ragana-search skill' : 'ragana-search skill (updated)');
  }

  return { settingsFile, skillFile, added };
}
