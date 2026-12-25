export const OPENING = 'opening…';
export const ADDING = 'adding…';
export const REMOVING = 'removing…';

export const added = (path: string): string => `added: ${path} — index to pick it up`;
export const removed = (name: string): string => `removed: ${name} — reindex to drop its excerpts`;
