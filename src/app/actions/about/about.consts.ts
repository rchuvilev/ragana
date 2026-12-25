import pkg from '../../../../package.json' with { type: 'json' };

export const OPENING_REPO = 'opening the repository';
export const OPENED = 'opened';
export const NO_HOMEPAGE = 'package.json names no homepage';

/**
 * Where the project lives.
 *
 * 🔴 READ FROM THE MANIFEST, never typed here. npm already carries the
 * URL (`homepage`, which is also what the registry page links to), and
 * a second copy in the interface is the one that goes stale the day
 * the repository moves. package.json ships inside the package, so the
 * import resolves wherever the program was installed.
 */
export const REPO_URL: string = (pkg as { homepage?: string }).homepage ?? '';
