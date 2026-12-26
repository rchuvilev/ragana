export const STARTING = 'starting the MCP server…';
export const STOPPING = 'stopping the MCP server…';

/** The number offered in the port field, and the CLI's own default. */
export const DEFAULT_PORT = '53901';

/**
 * 🔴 WHY THE INTERFACE SAYS THIS AFTER STARTING. The server is useful
 * only once a client is pointed at it, and the one thing a user then
 * needs is the URL — not the fact that a process exists.
 */
export const POINT_A_CLIENT_AT = 'point an MCP client at';
