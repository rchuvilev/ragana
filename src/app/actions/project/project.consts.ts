export const SWITCHING = 'switching…';
export const RENAMING = 'renaming…';
export const DELETING = 'deleting…';

export const switched = (name: string): string => `project: ${name}`;
export const renamed = (name: string): string => `renamed to ${name}`;
export const deleted = (name: string): string => `deleted: ${name}`;
