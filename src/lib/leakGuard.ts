// Leak guard: a runtime check that no outgoing request carries client text.
//
// What it checks, exactly:
//  - every client email body, and every evidence quote and privilege-log line produced from it, is broken
//    into overlapping 6-word runs ("shingles"), hashed, and kept in memory (never sent anywhere);
//  - every outgoing request body sent through fetch, XMLHttpRequest or navigator.sendBeacon is checked;
//    if it contains any protected 6-word run, the request is blocked before it leaves the browser.
// What it does not check: request URLs/headers (the app never puts content there), or text shorter than 6 words.
// The fictional sample case is not client text, so its emails are not protected (they may go to the cloud by design).
// It is a tripwire that catches mistakes in our own code, not a proof: the routing (ONLY_ON_DEVICE for client
// text) is what keeps client text local; the guard verifies it at runtime.
const N = 6;
const shingles = new Set<string>();
const listeners = new Set<() => void>();

// What the badge shows: counts and the last requests checked (host and path only, never bodies).
// Kept in sessionStorage so a reload of the same tab keeps the history.
export interface LeakEvent { t: number; host: string; path: string; blocked: boolean; why?: string }
const STATS_KEY = 'sealroom-leak-guard';
let checked = 0;
let blocked = 0;
let events: LeakEvent[] = [];
try {
  const saved = JSON.parse(sessionStorage.getItem(STATS_KEY) ?? 'null') as { checked: number; blocked: number; events: LeakEvent[] } | null;
  if (saved) ({ checked, blocked, events } = saved);
} catch {
  // Storage unavailable: counts start at zero for this page.
}
const persist = () => {
  try {
    sessionStorage.setItem(STATS_KEY, JSON.stringify({ checked, blocked, events }));
  } catch {
    // ignore
  }
};

const words = (s: string) => s.toLowerCase().replace(/[^a-z0-9@.'\s]/g, ' ').split(/\s+/).filter(Boolean);

function hash(s: string): string {
  // FNV-1a 32-bit. Enough to detect copied text; the hashes never leave the browser.
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(36);
}

export function protectText(text: string) {
  const w = words(text);
  for (let i = 0; i + N <= w.length; i++) shingles.add(hash(w.slice(i, i + N).join(' ')));
}

export function clearProtected() {
  shingles.clear();
}

export function containsProtected(body: string): boolean {
  if (!shingles.size) return false;
  const w = words(body);
  for (let i = 0; i + N <= w.length; i++) if (shingles.has(hash(w.slice(i, i + N).join(' ')))) return true;
  return false;
}

export const leakStats = () => ({ checked, blocked });
export const leakEvents = (): LeakEvent[] => [...events].reverse();

export function onLeakStats(fn: () => void) {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

const notify = () => {
  persist();
  listeners.forEach((f) => f());
};

function record(url: string | URL | undefined, isBlocked: boolean, why?: string) {
  let host = '', path = '';
  try {
    const u = new URL(String(url ?? ''), location.href);
    host = u.host;
    path = u.pathname.replace(/\/projects\/[^/]+/, '/projects/…');
  } catch {
    host = 'unknown';
  }
  checked++;
  if (isBlocked) blocked++;
  events.push({ t: Date.now(), host, path, blocked: isBlocked, why });
  if (events.length > 100) events = events.slice(-100);
  notify();
}

/** JSON request bodies escape newlines and quotes; match against the decoded string values instead. */
function decoded(text: string): string {
  try {
    const parts: string[] = [];
    const walk = (v: unknown) => {
      if (typeof v === 'string') parts.push(v);
      else if (Array.isArray(v)) v.forEach(walk);
      else if (v && typeof v === 'object') Object.values(v).forEach(walk);
    };
    walk(JSON.parse(text));
    return parts.join('\n');
  } catch {
    return text.replace(/\\[nrt]/g, ' ').replace(/\\"/g, '"');
  }
}

export const GUARD_MESSAGE = 'Leak guard blocked a request that contained client text.';

const isRecaptcha = (url?: string | URL) => {
  try {
    const u = new URL(String(url ?? ''), location.href);
    return u.host === 'www.google.com' && u.pathname.startsWith('/recaptcha/');
  } catch {
    return false;
  }
};

function inspect(body: unknown, url?: string | URL): void {
  let text: string | null = null;
  if (typeof body === 'string') text = decoded(body);
  else if (body instanceof URLSearchParams) text = body.toString();
  else if (body instanceof ArrayBuffer || ArrayBuffer.isView(body)) {
    // Raw bytes can be read synchronously: decode them and check like text.
    const bytes = body instanceof ArrayBuffer ? new Uint8Array(body) : new Uint8Array(body.buffer, body.byteOffset, body.byteLength);
    text = new TextDecoder('utf-8', { fatal: false }).decode(bytes);
  } else if (body instanceof Blob || body instanceof FormData) {
    // A Blob can't be read synchronously. The app itself never sends one; reCAPTCHA's own script (App Check)
    // sends small binary reports to www.google.com/recaptcha/, which never see client text. Anything else is blocked.
    if (isRecaptcha(url)) {
      record(url, false, 'reCAPTCHA report (binary, sent by Google\'s script)');
      return;
    }
    record(url, true, 'binary body');
    throw new Error('Leak guard blocked a non-text request body.');
  }
  if (text === null) return;
  if (containsProtected(text)) {
    record(url, true, 'contained a 6-word run of client text');
    throw new Error(GUARD_MESSAGE);
  }
  record(url, false);
}

let installed = false;
export function installLeakGuard() {
  if (installed) return;
  installed = true;
  const originalFetch = window.fetch.bind(window);
  window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : input;
    if (init?.body != null) inspect(init.body, url);
    else if (input instanceof Request && input.body) inspect(await input.clone().text(), url);
    return originalFetch(input, init);
  };
  const urls = new WeakMap<XMLHttpRequest, string>();
  const originalOpen = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function (this: XMLHttpRequest, ...args: unknown[]) {
    urls.set(this, String(args[1]));
    return (originalOpen as (...a: unknown[]) => void).apply(this, args);
  } as typeof XMLHttpRequest.prototype.open;
  const originalSend = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.send = function (body?: Document | XMLHttpRequestBodyInit | null) {
    if (body != null && !(body instanceof Document)) inspect(body, urls.get(this));
    return originalSend.call(this, body);
  };
  if (navigator.sendBeacon) {
    const originalBeacon = navigator.sendBeacon.bind(navigator);
    navigator.sendBeacon = (url: string | URL, data?: BodyInit | null) => {
      if (data != null) inspect(data, url);
      return originalBeacon(url, data);
    };
  }
}
