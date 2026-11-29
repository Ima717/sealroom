// Local persistence (IndexedDB in this browser only). Nothing here is ever sent anywhere.
import { del, get, set } from 'idb-keyval';
import type { Email, GoldLabel, Matter, Protocol, ReviewResult } from './types';

export interface Session {
  matter: Matter;
  protocol: Protocol | null;
  protocolEngine: string | null;
  emails: Email[];
  canaryLabels: GoldLabel[];
  queue: string[]; // review order (client emails + canaries mixed)
  results: Record<string, ReviewResult>;
  overrides: Record<string, Partial<ReviewResult>>;
  unreadable: string[];
  signedOff: boolean;
  /** Wall-clock time of review runs and emails finished in them, for an honest emails-per-hour figure. */
  runStats?: { ms: number; emails: number };
}

const KEY = 'sealroom-session-v2'; // v2: results carry clear error states; v1 sessions from the first deploy are ignored
export const saveSession = (s: Session) => set(KEY, s);
export const loadSession = () => get<Session>(KEY);
export const clearSession = () => del(KEY);
