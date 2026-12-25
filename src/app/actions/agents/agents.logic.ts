import type { ActionContext } from '../actions.d';
import { INSTALLING, RESTART, UNINSTALLING } from './agents.consts';

/**
 * How a model reaches this base. Two halves, and they answer different
 * questions: the hook attaches excerpts to every prompt, the skill lets
 * the model decide to search, the slash command is for when a person
 * has decided.
 *
 * The CLI's own output is shown rather than summarised — it names the
 * files it wrote, and those are what somebody will go and look at.
 */
export function makeAgents(ctx: ActionContext) {
  // 🔴 `--local` IS SENT ONLY WHEN IT IS ASKED FOR, like every other
  // flag here: the command's own default is the home directory, and
  // repeating it would be a second place that decision lives.
  const install = (target: string, local = false) => ctx.act(INSTALLING, async () => {
    const result = await ctx.run(['--install', target, ...(local ? ['--local'] : [])]);
    ctx.report(result, `${result.stdout.trim()}\n${RESTART}`);
  });
  // 🔴 THE REVERSE OPERATION, AND IT HAD NONE. Everything above writes
  // into the user's own settings.json; until `--uninstall` existed the
  // only way back was to edit that file by hand. It is deliberately
  // scope-less here — the one question being asked is "is it gone?",
  // and an answer that depends on recalling which scope it went into
  // is not an answer, so the CLI sweeps both.
  const uninstallAgents = () => ctx.act(UNINSTALLING, async () => {
    const result = await ctx.run(['--uninstall']);
    ctx.report(result, result.stdout.trim());
  });

  return {
    installSkill: (local?: boolean) => install('claude', local),
    installCommand: (local?: boolean) => install('command', local),
    installCodexCommand: () => install('codex'),
    uninstallAgents,
  };
}
