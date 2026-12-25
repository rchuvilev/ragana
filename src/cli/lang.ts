// A wrapper over core/lang.mjs.
//
// The logic itself lives in the core and runs in the browser unchanged:
// there is not a single platform call in it. This file exists so that
// the TypeScript code in src/ can import it the usual way.
export {
  scriptProfile, isMostlyLatin, tesseractLangs, florenceDecision,
} from '../core/lang.mjs';
export type { ScriptProfile } from '../core/lang.mjs';
