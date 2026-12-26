import type { ActionContext } from '../actions.d';
import { STARTING, STOPPING, POINT_A_CLIENT_AT } from './mcp.consts';

/**
 * Starting and stopping the MCP server from the interface.
 *
 * 🔴 THE SERVER DOES NOT EXIT, which is what makes this different from
 * every other action here. `ctx.run` awaits the child, so asking for
 * `--mcp` through it would hang the interface on a keystroke with no
 * way back — the screen would stay busy until the server was killed
 * from another terminal. The shell therefore starts it DETACHED and
 * reports the port, and the only thing awaited is the CLI saying it
 * has the port.
 *
 * 🔴 AND STOPPING GOES THROUGH THE CLI TOO, not through a kill from
 * this process. The CLI verifies that the pid it is about to signal is
 * still answering as ragana on the recorded port; a shell that killed
 * the pid directly would skip that check and could stop whatever had
 * inherited the number.
 */
export function makeMcp(ctx: ActionContext) {
  const startMcp = (port: string) => {
    const trimmed = port.trim();
    // 🔴 VALIDATED HERE, BEFORE THE CALL. An empty field means "the
    // CLI's default" and is allowed; anything that is not a port is
    // refused on the screen, where the person can fix it, rather than
    // being spent on a process that will exit with a usage error the
    // interface would have to unpack.
    if (trimmed !== '') {
      const n = Number(trimmed);
      if (!Number.isInteger(n) || n < 1 || n > 65535) {
        ctx.say(`not a port: ${trimmed}`, 'warn');
        return Promise.resolve();
      }
    }
    return ctx.act(STARTING, async () => {
      const args = ['--mcp', '--json', ...(trimmed ? ['--port', trimmed] : [])];
      const result = await ctx.run(args);
      if (result.code !== 0) {
        ctx.report(result, '');
        return;
      }
      let url = '';
      try {
        url = (JSON.parse(result.stdout.trim()) as { url?: string }).url ?? '';
      } catch { /* the sentence below still says the useful half */ }
      ctx.say(url ? `${POINT_A_CLIENT_AT} ${url}` : result.stdout.trim(), 'ok');
    });
  };

  const stopMcp = () => ctx.act(STOPPING, async () => {
    const result = await ctx.run(['--mcp', '--stop']);
    ctx.report(result, result.stdout.trim());
  });

  return { startMcp, stopMcp };
}
