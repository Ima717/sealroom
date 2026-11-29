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
}

const KEY = 'sealroom-session-v1';
export const saveSession = (s: Session) => set(KEY, s);
export const loadSession = () => get<Session>(KEY);
export const clearSession = () => del(KEY);
