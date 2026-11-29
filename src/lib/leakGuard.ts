// Leak guard: a runtime check that no outgoing request carries client text.
//
// What it checks, exactly:
//  - every client email body, and every evidence quote and privilege-log line produced from it, is broken
//    into overlapping 6-word runs ("shingles"), hashed, and kept in memory (never sent anywhere);
//  - every outgoing request body sent through fetch, XMLHttpRequest or navigator.sendBeacon is checked;
//    if it contains any protected 6-word run, the request is blocked before it leaves the browser.
// What it does not check: request URLs/headers (the app never puts content there), or text shorter than 6 words.
// It is a tripwire that catches mistakes in our own code, not a proof: the routing (ONLY_ON_DEVICE for client
// text) is what keeps client text local; the guard verifies it at runtime.
const N = 6;
const shingles = new Set<string>();
let checked = 0;
let blocked = 0;
const listeners = new Set<() => void>();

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

export function onLeakStats(fn: () => void) {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

const notify = () => listeners.forEach((f) => f());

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

function inspect(body: unknown): void {
  let text: string | null = null;
  if (typeof body === 'string') text = decoded(body);
  else if (body instanceof URLSearchParams) text = body.toString();
  else if (body instanceof Blob || body instanceof ArrayBuffer || ArrayBuffer.isView(body) || body instanceof FormData) {
    // The app sends only JSON strings; any binary body is unexpected, so it is blocked outright.
    checked++;
    blocked++;
    notify();
    throw new Error('Leak guard blocked a non-text request body.');
  }
  if (text === null) return;
  checked++;
  if (containsProtected(text)) {
    blocked++;
    notify();
    throw new Error('Leak guard blocked a request that contained client text.');
  }
  notify();
}

let installed = false;
export function installLeakGuard() {
  if (installed) return;
  installed = true;
  const originalFetch = window.fetch.bind(window);
  window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    if (init?.body != null) inspect(init.body);
    else if (input instanceof Request && input.body) inspect(await input.clone().text());
    return originalFetch(input, init);
  };
  const originalSend = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.send = function (body?: Document | XMLHttpRequestBodyInit | null) {
    if (body != null && !(body instanceof Document)) inspect(body);
    return originalSend.call(this, body);
  };
  if (navigator.sendBeacon) {
    const originalBeacon = navigator.sendBeacon.bind(navigator);
    navigator.sendBeacon = (url: string | URL, data?: BodyInit | null) => {
      if (data != null) inspect(data);
      return originalBeacon(url, data);
    };
  }
}
