/**
 * The one thing this screen offers.
 *
 * 🔴 ONE BUTTON AND NO MENU. Nothing else on it would work: the
 * models are what every command needs, so a project list or a search
 * field here would be rows that answer "the environment is not
 * prepared". A screen with a single action does not need a cursor
 * either — Enter is unambiguous when there is one thing to press.
 */
export const INSTALL_LABEL = '📥 Install models and tools locally';

export const SETUP_TITLE = 'Setup';
export const SETUP_WHY = 'the models for search, image descriptions and speech, the ONNX runtime, and the programs that read PDFs, scans, audio and video';
export const SETUP_SIZE = '~520 MB, once per machine — it stays in ~/.ragana';
export const SETUP_HELP = 'Enter install · Ctrl+C exit';
export const SETUP_BUSY_HELP = 'Esc cancel · Ctrl+C exit';

/** Shown while nothing has been reported yet. */
export const SETUP_WORKING = 'starting…';
