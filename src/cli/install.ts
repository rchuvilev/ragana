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

import { mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { realpathSync } from 'node:fs';
import { writeAtomic } from './atomic.ts';
import { dirname, join } from 'node:path';
import { homedir } from 'node:os';
// The path comes from the import rather than being built by hand, so
// the file is found wherever the package was installed — the same
// mechanism that locates the model (see src/assets.ts).
import skillTemplate from '../agentic/skill-ragana-search.md' with { type: 'file' };
import commandTemplate from '../agentic/command-ragana-search.md' with { type: 'file' };
import codexTemplate from '../agentic/codex-ragana-search.md' with { type: 'file' };
import blockQuery from '../agentic/blocks/query.md' with { type: 'file' };
import blockAnswer from '../agentic/blocks/answer.md' with { type: 'file' };
import blockRules from '../agentic/blocks/rules.md' with { type: 'file' };

/**
 * What every wrapper says the same way, kept in one file each.
 *
 * The three templates differ only in the frame their host needs —
 * frontmatter, headings, `$ARGUMENTS`, which calls to show. The rules,
 * the exit codes and the cross-language warning are the same text in
 * all three, and used to be three paraphrases of it: the short ones had
 * silently dropped two of the five rules. See
 * `src/agentic/blocks/README.md`.
 *
 * 🔴 STATIC IMPORTS, never a read of the directory — that is what makes
 * the paths resolve in an installed package and not only in this
 * repository (the same rule as `src/cli/assets.ts`).
 */
const BLOCKS: Record<string, string> = {
  QUERY: blockQuery,
  ANSWER: blockAnswer,
  RULES: blockRules,
};

interface HookEntry { type: 'command'; command: string; timeout?: number }
interface HookMatcher { matcher?: string; hooks: HookEntry[] }

/**
 * Is this hook entry one of ours?
 *
 * 🔴 BY THE PROGRAM, NOT BY THE EXACT STRING. Idempotency used to
 * compare the whole command line, so anything that changed it left the
 * old entry in place and added a second one: the CLI moving from
 * `src/main.ts` to `src/cli/main.ts` did it, and so does installing
 * into a different project. Found in a real settings.json with two
 * entries, the first pointing at a file that no longer exists — and
 * because a hook's only failure mode is silence, nothing said so.
 *
 * The package's `src` directory identifies an installation from this
 * tree and survives the entry point moving inside it; the bare name
 * covers the one on PATH, which is what a global install gets. Both
 * are additionally required to carry `--hook`, so a hook somebody else
 * wrote that merely mentions a path of ours is left alone.
 *
 * 🔴 AND ANY *OTHER* INSTALLATION OF OURS, WHICH IS THE NORMAL CASE.
 * The two tests above both describe THIS tree, so a hook written by a
 * different copy — the npx one at `<prefix>/node_modules/ragana/
 * src/cli/main.ts`, a second checkout, a moved folder — matched
 * neither: not our `src`, and the word `ragana` there is delimited by
 * slashes rather than whitespace. It was therefore classed as a
 * stranger and left in place, while a second hook was appended beside
 * it. Both then ran on every prompt, the older one against a path that
 * may no longer exist — and a hook's only failure mode is silence, so
 * nothing said so. Measured 2026-12-25: installed from /tmp, reinstalled
 * from elsewhere, and the reinstall reported success while changing
 * nothing. Hence the third test: our entry point by PATH SHAPE,
 * wherever the copy happens to live.
 */
const ENTRY = /(^|\/)ragana\/src\/cli\/main\.ts(\s|$)|(^|\/)ragana\/src\/main\.ts(\s|$)/;

export function ourHook(command: string): boolean {
  if (!/(^|\s)--hook(\s|$)/.test(command)) return false;
  const src = dirname(dirname(new URL('./main.ts', import.meta.url).pathname));
  return command.includes(src)
    || /(^|[\s"'])ragana(\s|$)/.test(command)
    || ENTRY.test(command);
}

/**
 * The command line that re-runs this program.
 *
 * An absolute path, never the bare name: a hook runs with the editor's
 * environment, not a login shell's, so a PATH lookup would fail
 * silently — which for a hook means no context and no explanation.
 */
export function selfCommand(): string {
  return `${process.execPath} run ${new URL('./main.ts', import.meta.url).pathname}`;
}

/**
 * The command the SKILL prints — short when it is safe to be short.
 *
 * 🔴 A MODEL WRITES THIS LINE OUT ON EVERY CALL, and the absolute form
 * is two long paths of pure overhead. `ragana` on PATH is the same
 * program through the launcher, so it is used when PATH really resolves
 * to THIS package: a different installation on PATH would search a
 * different knowledge base, silently.
 *
 * The hook keeps the absolute command regardless — it runs with the
 * editor's environment and not a login shell's, so a PATH lookup there
 * fails silently, and silence is the hook's only failure mode.
 */
export function skillCommand(): string {
  const found = Bun.which('ragana');
  if (!found) return selfCommand();
  const ours = new URL('./launcher.js', import.meta.url).pathname;
  try {
    return realpathSync(found) === realpathSync(ours) ? 'ragana' : selfCommand();
  } catch {
    return selfCommand();
  }
}

/**
 * A template with its blocks inlined and the call spelled out.
 *
 * Blocks FIRST, then `{{RAGANA}}`, so a block may name the call — and
 * `answer.md` does. 🔴 Anything left in braces is a typo in a template
 * and throws here: an unresolved placeholder is text a model reads as
 * an instruction, and nothing downstream would notice it.
 */
async function render(template: string, command: string): Promise<string> {
  let text = await Bun.file(template).text();
  for (const [name, block] of Object.entries(BLOCKS)) {
    const mark = `{{${name}}}`;
    if (text.includes(mark)) {
      text = text.replaceAll(mark, (await Bun.file(block).text()).trim());
    }
  }
  text = text.replaceAll('{{RAGANA}}', command);
  const left = text.match(/\{\{[A-Z_]+\}\}/);
  if (left) throw new Error(`unknown placeholder ${left[0]} in ${template}`);
  return text;
}

/** The skill's text with the call spelled out for this installation. */
export function skillText(command: string): Promise<string> {
  return render(skillTemplate, command);
}

/** Writes a template with the call spelled out, unless it is already there. */
async function writeTemplate(
  template: string, file: string, command: string,
): Promise<{ file: string; written: boolean }> {
  await mkdir(dirname(file), { recursive: true });
  const text = await render(template, command);
  const existing = await Bun.file(file).exists() ? await Bun.file(file).text() : null;
  if (existing === text) return { file, written: false };
  await writeFile(file, text, 'utf8');
  return { file, written: true };
}

/**
 * `/ragana-search <question>` in Claude Code.
 *
 * A THIRD way in, and deliberately the narrowest. The hook never asks,
 * the skill decides for itself whether a question is worth a search —
 * and this is for when a person has decided: they type the command. It
 * applies the skill rather than restating it, so the rules live in one
 * file.
 *
 * 🔴 IN THE HOME DIRECTORY, like everything else this installs — see
 * `claudeDir`.
 */
export function installCommand(
  opts: { command: string; claudeDir: string },
): Promise<{ file: string; written: boolean }> {
  return writeTemplate(
    commandTemplate,
    join(opts.claudeDir, 'commands', 'ragana-search.md'),
    opts.command,
  );
}

/**
 * The two places Claude Code reads from, and the default is the home.
 *
 * 🔴 IT USED TO BE THE CURRENT DIRECTORY AND NOTHING ELSE. A knowledge
 * base is not a property of the folder a terminal happens to sit in:
 * the hook and the skill carry the PROJECT they were installed with
 * (`--project`), so a per-folder copy bought nothing and cost a
 * reinstall in every repository — and a stale copy in one of them goes
 * on running on every prompt typed there, which is the hook's one
 * failure mode (silence) with no way to notice it. Claude Code reads
 * `~/.claude/settings.json`, `~/.claude/skills/` and
 * `~/.claude/commands/` exactly as it reads a project's own, and Codex
 * has only ever had the home directory.
 *
 * The project remains a choice (`--install claude --local`), because
 * one repository with its own base is a real case — and a project's
 * own `.claude/` WINS over the home one where both exist, which is
 * Claude Code's precedence and not ours.
 *
 * 🔴 BOTH PATHS ARE ANSWERED BY `--status --json`, so the interface
 * can offer the choice without spelling either of them: a second place
 * that decides where the installer writes is a second place to be
 * wrong about it.
 */
export const claudeGlobal = (home?: string): string => join(home ?? homedir(), '.claude');
export const claudeProject = (dir = process.cwd()): string => join(dir, '.claude');

/**
 * The same command in Codex, which has no skills — so the rules are in
 * the file itself.
 *
 * 🔴 IT GOES INTO THE HOME DIRECTORY, not into the project: Codex keeps
 * custom commands globally. Newer versions read `~/.codex/commands/`
 * and older ones `~/.codex/prompts/`, so whichever is already there
 * wins and a fresh install gets the current name.
 */
export async function installCodexCommand(
  opts: { command: string; home?: string },
): Promise<{ file: string; written: boolean }> {
  const codex = join(opts.home ?? homedir(), '.codex');
  const dir = await Bun.file(join(codex, 'commands')).exists()
    || !(await Bun.file(join(codex, 'prompts')).exists())
    ? join(codex, 'commands')
    : join(codex, 'prompts');
  return writeTemplate(codexTemplate, join(dir, 'ragana-search.md'), opts.command);
}

export interface InstallResult {
  settingsFile: string;
  skillFile: string;
  /** What was added; empty when everything was already in place. */
  added: string[];
}

export async function installClaude(
  opts: {
    project: string; command: string;
    /** Which `.claude` to write into — `claudeGlobal()` or `claudeProject()`. */
    claudeDir: string;
    /** The workspace the hook and the skill carry, when it is not the default. */
    workspace?: string;
    /** What the skill prints, when it differs from the hook's command. */
    skill?: string;
  },
): Promise<InstallResult> {
  const dir = opts.claudeDir;
  const settingsFile = join(dir, 'settings.json');
  await mkdir(dir, { recursive: true });

  let settings: Record<string, unknown> = {};
  try {
    const parsed = JSON.parse(await readFile(settingsFile, 'utf8')) as unknown;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      settings = parsed as Record<string, unknown>;
    }
  } catch { /* no file yet, or not ours to understand */ }

  const hooks = (settings.hooks ??= {}) as Record<string, HookMatcher[]>;
  const added: string[] = [];
  const where = opts.workspace ? ` --home ${opts.workspace}` : '';
  const scoped = `${opts.skill ?? opts.command} --project ${opts.project}${where}`;

  // The timeout is in seconds and generous on purpose: the search runs
  // in the hook's own process and takes ~1.4 s on a base of twenty
  // thousand chunks — 5 s would be cutting it fine on a cold
  // filesystem, and a hook killed mid-run just means no context.
  const hookCommand = `${opts.command} --hook --project ${opts.project}${where}`;
  const list = (hooks.UserPromptSubmit ??= []);
  // Idempotent, and it CLEANS: reinstalling must not stack copies of
  // the hook, and an earlier one that no longer matches this command is
  // a copy too — it still runs on every prompt, against whatever
  // project it was given. See `ourHook`.
  let present = false;
  let stale = 0;
  for (let i = list.length - 1; i >= 0; i -= 1) {
    const matcher = list[i];
    if (!matcher) continue;
    const kept = (matcher.hooks ?? []).filter((h) => {
      // 🔴 The exact-match branch must keep exactly ONE entry. It used
      // to `return true` unconditionally, so a settings.json holding two
      // character-for-character identical copies kept both for ever:
      // each one matched, each one was kept, and the next install
      // reported "already installed". Only hooks that DIFFERED were
      // de-duplicated — the easy case was the broken one.
      if (h.command === hookCommand) {
        if (present) { stale += 1; return false; }
        present = true;
        return true;
      }
      if (ourHook(h.command)) { stale += 1; return false; }
      return true;
    });
    matcher.hooks = kept;
    // A matcher left with no hooks is ours and empty: somebody else's
    // settings never get an empty object left behind in them.
    if (kept.length === 0) list.splice(i, 1);
  }
  if (!present) {
    list.push({ hooks: [{ type: 'command', command: hookCommand, timeout: 15 }] });
    added.push('UserPromptSubmit hook');
  }
  if (stale > 0) added.push(`${stale} outdated hook${stale === 1 ? '' : 's'} removed`);
  // Atomically, and this one matters most: settings.json is the USER's
  // file, it holds hooks and permissions we did not put there, and
  // nothing can regenerate it. A torn write would break their Claude
  // Code, not ours.
  await writeAtomic(settingsFile, JSON.stringify(settings, null, 2) + '\n');

  // The skill is rewritten every time rather than merged: it is ours,
  // it has no user content in it, and a stale copy would teach the
  // model a call that no longer exists.
  const skillDir = join(dir, 'skills', 'ragana-search');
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

export interface UninstallResult {
  settingsFile: string;
  /** What was taken out; empty when there was nothing of ours. */
  removed: string[];
}

/**
 * Take back everything `installClaude` (and `--install command`) wrote.
 *
 * 🔴 IT DID NOT EXIST. Measured 2026-12-25: `--uninstall`, `--remove`
 * and `--install none` all exited 2 as unknown usage, so a person who
 * wanted the hook to stop had to hand-edit settings.json — the file
 * holding the hooks and permissions THEY put there, where a slip
 * breaks their editor and not ours. A program that writes into
 * somebody else's configuration owes them the reverse operation.
 *
 * 🔴 IT REMOVES BY `ourHook`, NOT BY THE EXACT COMMAND, so the hook of
 * an installation that is already deleted — the npx copy in a tmpdir
 * that a reboot took — is cleaned up by any other copy. That is the
 * only route to removing it at all once the writer is gone.
 *
 * Everything else is left exactly as found: other entries in
 * UserPromptSubmit, other events, every unrelated key, and the file
 * itself when there was nothing of ours in it.
 */
export async function uninstallClaude(
  opts: { claudeDir: string },
): Promise<UninstallResult> {
  const dir = opts.claudeDir;
  const settingsFile = join(dir, 'settings.json');
  const removed: string[] = [];

  let settings: Record<string, unknown> | null = null;
  try {
    const parsed = JSON.parse(await readFile(settingsFile, 'utf8')) as unknown;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      settings = parsed as Record<string, unknown>;
    }
  } catch { /* no file, or none we can parse — nothing to take out of it */ }

  if (settings) {
    const hooks = settings.hooks as Record<string, HookMatcher[]> | undefined;
    const list = hooks?.UserPromptSubmit;
    let gone = 0;
    if (Array.isArray(list)) {
      for (let i = list.length - 1; i >= 0; i -= 1) {
        const matcher = list[i];
        if (!matcher) continue;
        const kept = (matcher.hooks ?? []).filter((h) => {
          if (ourHook(h.command)) { gone += 1; return false; }
          return true;
        });
        matcher.hooks = kept;
        if (kept.length === 0) list.splice(i, 1);
      }
      // Our scaffolding goes too: a user who had no hooks of their own
      // gets their file back as it was, not with an empty array in it.
      if (list.length === 0) delete hooks!.UserPromptSubmit;
      if (hooks && Object.keys(hooks).length === 0) delete settings.hooks;
    }
    if (gone > 0) {
      removed.push(`${gone} hook${gone === 1 ? '' : 's'}`);
      await writeAtomic(settingsFile, JSON.stringify(settings, null, 2) + '\n');
    }
  }

  // Ours by name and ours alone — a directory and two files we wrote,
  // never a sweep of anything that merely sits beside them.
  const skillDir = join(dir, 'skills', 'ragana-search');
  if (await Bun.file(join(skillDir, 'SKILL.md')).exists()) {
    await rm(skillDir, { recursive: true, force: true });
    removed.push('ragana-search skill');
  }
  for (const cmd of [join(dir, 'commands', 'ragana-search.md')]) {
    if (await Bun.file(cmd).exists()) {
      await rm(cmd, { force: true });
      removed.push('/ragana-search command');
    }
  }

  return { settingsFile, removed };
}

/**
 * The Codex half of the same removal — its commands live in the home
 * directory under either of two names, and both are checked because a
 * version change is exactly when a stale copy gets left behind.
 */
export async function uninstallCodexCommand(
  opts: { home?: string },
): Promise<string[]> {
  const codex = join(opts.home ?? homedir(), '.codex');
  const removed: string[] = [];
  for (const sub of ['commands', 'prompts']) {
    const file = join(codex, sub, 'ragana-search.md');
    if (await Bun.file(file).exists()) {
      await rm(file, { force: true });
      removed.push(file);
    }
  }
  return removed;
}
