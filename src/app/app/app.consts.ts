import type { AppState } from './app.d';
import { DEFAULT_OPTIONS } from '../options/options.consts';

export const INITIAL_STATE: AppState = {
  status: null,
  projects: [],
  searches: [],
  flags: [],
  opened: null,
  options: DEFAULT_OPTIONS,
  busy: false,
  progress: '',
  printed: [],
  results: { kind: 'none' },
  summary: '',
};
