import type { ActionContext } from '../actions.d';
import { DELETING, RENAMING, SWITCHING, deleted, renamed, switched } from './project.consts';

/**
 * The project: a directory, and the only thing every other command
 * works inside.
 *
 * 🔴 THE CLI REMEMBERS THE CHOICE, so the screen does not. Switching is
 * `--project <name> --status`: any command creates the project it names
 * and writes the choice into projects.json, which means the next
 * command — from this screen, another terminal or a hook — agrees about
 * which base is current. A copy of that choice kept here would be the
 * one that goes stale.
 */
export function makeProject(ctx: ActionContext, refresh: () => Promise<void>) {
  return {
    /** Switching and creating are the same call: a name that is new becomes a project. */
    useProject: (name: string) => ctx.act(SWITCHING, async () => {
      ctx.report(await ctx.run(['--project', name, '--status']), switched(name));
      await refresh();
    }),

    renameProject: (name: string) => ctx.act(RENAMING, async () => {
      ctx.report(await ctx.run(['--rename-project', name]), renamed(name));
      await refresh();
    }),

    /**
     * 🔴 `--force`, because the CLI's own confirmation needs a TTY the
     * child process has not got. The question is asked on screen before
     * this runs — see the `confirm` pane.
     */
    removeProject: (name: string) => ctx.act(DELETING, async () => {
      ctx.report(await ctx.run(['--rm-project', name, '--force']), deleted(name));
      await refresh();
    }),
  };
}
