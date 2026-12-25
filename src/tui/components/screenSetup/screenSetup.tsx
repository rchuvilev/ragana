import { Box, useApp as useInkApp, useInput } from 'ink';
import { useApp } from '../../../app/app/app.logic';
import { AtomLine } from '../atomLine/atomLine';
import { BlockHeader } from '../blockHeader/blockHeader';
import {
  INSTALL_LABEL, SETUP_BUSY_HELP, SETUP_HELP, SETUP_SIZE, SETUP_TITLE,
  SETUP_WHY, SETUP_WORKING,
} from './screenSetup.consts';

/**
 * The first screen on a machine that has nothing installed yet.
 *
 * 🔴 IT EXISTS BECAUSE THE PREPARATION USED TO HAPPEN BEFORE THE
 * INTERFACE. `gui` was in the CLI's `NEEDS_ASSETS`, so starting ragana
 * on a fresh machine downloaded 113 MB and scrolled a shell script
 * where a program was expected — and a failure left nothing on screen
 * to explain itself. The interface starts regardless now; this is what
 * it shows while `--status` says the environment is not ready.
 *
 * It is chosen by the STATUS and not by anything held here, so the way
 * out of it is the refresh that `setup` ends with: the same screen
 * disappears because the answer changed, which is also what happens if
 * somebody prepares the machine from another terminal.
 */
export function ScreenSetup() {
  const { state, actions } = useApp();
  const { exit } = useInkApp();

  useInput((_input, key) => {
    if (key.return && !state.busy) void actions.setup();
    // Esc while it runs reaches the child as SIGTERM, like every other
    // command the interface starts.
    if (key.escape && state.busy) exit();
  });

  return (
    <Box flexDirection="column">
      <BlockHeader path={[SETUP_TITLE]} />
      <Box flexDirection="column" marginTop={1} marginBottom={1}>
        <AtomLine text={SETUP_WHY} tone="muted" wrap="truncate" />
        <AtomLine text={SETUP_SIZE} tone="muted" wrap="truncate" />
      </Box>
      {/* The button is the only row, so it is the only thing that can
          be acted on — there is no cursor to draw and nothing to walk
          between. While it runs it gives its place to the progress, at
          the same height, the same way the menu does. */}
      <Box justifyContent="center">
        <AtomLine
          text={state.busy ? (state.progress || SETUP_WORKING) : `  ${INSTALL_LABEL}  `}
          tone="accent"
          bold={!state.busy}
          wrap="truncate"
        />
      </Box>
      <Box marginTop={1}>
        <AtomLine text={state.busy ? SETUP_BUSY_HELP : SETUP_HELP} tone="brand" italic />
      </Box>
    </Box>
  );
}
