// A per-tab ceiling on cloud AI calls, so one visitor running the sample over and over can't run up the bill.
// This is a courtesy limit, not a security boundary: a new tab starts a new count. The project's real limits are
// App Check, the per-user quota on the Firebase AI Logic API, and the billing budget alert.

const KEY = 'sealroom-cloud-calls';
export const CLOUD_CALL_LIMIT = 400; // two full cloud runs of the 200-email sample

let inMemory = 0;

function read(): number {
  try {
    const v = Number(sessionStorage.getItem(KEY));
    return Number.isFinite(v) && v > inMemory ? v : inMemory;
  } catch {
    return inMemory;
  }
}

function write(n: number) {
  inMemory = n;
  try {
    sessionStorage.setItem(KEY, String(n));
  } catch {
    // Storage can be unavailable (privacy modes); the in-memory count still applies.
  }
}

export class CloudLimitError extends Error {
  constructor() {
    super(`This tab has reached its limit of ${CLOUD_CALL_LIMIT} cloud AI calls.`);
    this.name = 'CloudLimitError';
  }
}

export const cloudCallsUsed = () => read();
export const cloudBudgetLeft = () => Math.max(0, CLOUD_CALL_LIMIT - read());

/** Call before any request that will or may go to the cloud. */
export function assertCloudBudget() {
  if (read() >= CLOUD_CALL_LIMIT) throw new CloudLimitError();
}

/** Call after a request that the response says ran in the cloud. */
export function countCloudCall() {
  write(read() + 1);
}

// Token usage of this tab's cloud calls, read from each response's usageMetadata. Shown on the results screen.
export interface CloudUsage { calls: number; input: number; output: number }
const usage: CloudUsage = { calls: 0, input: 0, output: 0 };
export function recordUsage(u?: { promptTokenCount?: number; candidatesTokenCount?: number; thoughtsTokenCount?: number }) {
  usage.calls += 1;
  usage.input += u?.promptTokenCount ?? 0;
  usage.output += (u?.candidatesTokenCount ?? 0) + (u?.thoughtsTokenCount ?? 0);
}
export const cloudUsage = (): CloudUsage => ({ ...usage });
/** Start counting from a matter's saved usage (or zero), so the figure is per matter and survives a reload. */
export function setUsage(u?: CloudUsage) {
  usage.calls = u?.calls ?? 0;
  usage.input = u?.input ?? 0;
  usage.output = u?.output ?? 0;
}
