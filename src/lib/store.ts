// Local persistence (IndexedDB in this browser only). Nothing here is ever sent anywhere.
import { del, get, keys, set } from 'idb-keyval';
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
  /** Cloud calls and tokens used by this matter (shown on the results screen). */
  cloudUsage?: { calls: number; input: number; output: number };
}

const KEY = 'sealroom-session-v2'; // v2: results carry clear error states; v1 sessions from the first deploy are ignored
export const saveSession = (s: Session) => set(KEY, s);
export const loadSession = () => get<Session>(KEY);

/** Every key this app has ever written (v1 came from the first deploy). */
const isOurs = (k: IDBValidKey) => typeof k === 'string' && k.startsWith('sealroom-');

/** Permanently delete the matter: every Sealroom record in IndexedDB, plus this tab's guard log and cloud-use count. */
export async function clearSession() {
  for (const k of await keys()) if (isOurs(k)) await del(k);
  try {
    for (const k of Object.keys(sessionStorage)) if (k.startsWith('sealroom-')) sessionStorage.removeItem(k);
  } catch {
    // storage unavailable
  }
}

/** Remove records from older versions of the app that the current one can't read. */
export async function dropStaleSessions() {
  for (const k of await keys()) if (isOurs(k) && k !== KEY) await del(k);
}
