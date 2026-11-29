// Turn Firebase AI Logic / Gemini API failures into plain messages, and decide what the app should do.
//
// Known shapes (Gemini Developer API behind the Firebase AI Logic gateway):
//   429 RESOURCE_EXHAUSTED "Your prepayment credits are depleted…"   → prepaid credit is at $0 (some reports: 402)
//   429 RESOURCE_EXHAUSTED (quota / rate)                              → per-user or per-model rate limit; retry later
//   401/403 mentioning App Check                                       → App Check token missing or rejected
//   403 PERMISSION_DENIED / api-not-enabled                            → project not set up for the API
//   500/503 "overloaded" / "unavailable"                               → transient; retry
import { CloudLimitError, CLOUD_CALL_LIMIT } from './cloudBudget';

export type CloudProblem = 'device' | 'guard' | 'credit' | 'rate' | 'transient' | 'appcheck' | 'setup' | 'tab-limit' | 'offline' | 'other';

export interface Classified {
  kind: CloudProblem;
  title: string;
  detail: string;
  /** Stop the whole run (every following cloud call would fail the same way). */
  stopsRun: boolean;
  /** Worth retrying the same call after a pause. */
  retryable: boolean;
  retryAfterMs?: number;
}

interface ErrorLike {
  message?: string;
  code?: string;
  customErrorData?: { status?: number; statusText?: string; errorDetails?: { '@type'?: string; retryDelay?: string; reason?: string }[] };
}

function retryDelayMs(e: ErrorLike): number | undefined {
  const info = e.customErrorData?.errorDetails?.find((d) => d.retryDelay);
  const m = info?.retryDelay?.match(/^([\d.]+)s$/);
  return m ? Math.round(parseFloat(m[1]) * 1000) : undefined;
}

export function classifyAIError(err: unknown): Classified {
  if (err instanceof CloudLimitError) {
    return {
      kind: 'tab-limit',
      title: 'This tab has used its cloud allowance.',
      detail: `Each browser tab can make ${CLOUD_CALL_LIMIT} cloud AI calls, about two full runs of the sample. Review with the on-device model still works on laptops that have it.`,
      stopsRun: true,
      retryable: false,
    };
  }
  const e = (err ?? {}) as ErrorLike;
  const msg = `${e.message ?? String(err)} ${e.customErrorData?.statusText ?? ''} ${(e.customErrorData?.errorDetails ?? []).map((d) => d.reason ?? '').join(' ')}`;
  const status = e.customErrorData?.status ?? Number(msg.match(/\[(\d{3})\b/)?.[1] ?? NaN);

  if (/leak guard/i.test(msg)) {
    return {
      kind: 'guard',
      title: 'The leak guard stopped a request that contained client text.',
      detail: 'Nothing was sent. The run is paused. This should not happen; open the guard log from the header badge to see which request it was.',
      stopsRun: true,
      retryable: false,
    };
  }
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return {
      kind: 'offline',
      title: 'You are offline.',
      detail: 'Cloud steps need a connection. Review with the on-device model keeps working; press Resume when you are back online.',
      stopsRun: true,
      retryable: false,
    };
  }
  if (status === 402 || /prepayment|credits? (are |is )?depleted|credit balance|billing/i.test(msg)) {
    return {
      kind: 'credit',
      title: 'This demo has run out of cloud AI credit.',
      detail:
        'Cloud steps are paused and nothing was charged. Review with the on-device model still works. ' +
        'Project owner: add credit in Google AI Studio → Billing for this project, wait a few minutes, then press Resume.',
      stopsRun: true,
      retryable: false,
    };
  }
  if (/app ?check|appcheck|attestation|recaptcha/i.test(msg)) {
    return {
      kind: 'appcheck',
      title: 'Google Cloud did not accept this browser’s app check.',
      detail: 'Cloud steps are blocked. Reload the page and try again. Running locally? Register your App Check debug token (see the README).',
      stopsRun: true,
      retryable: false,
    };
  }
  if (e.code === 'api-not-enabled' || status === 403 || /PERMISSION_DENIED|has not been used|is disabled/i.test(msg)) {
    return {
      kind: 'setup',
      title: 'The cloud AI service is not set up for this project.',
      detail: 'Cloud steps are paused. Project owner: check that Firebase AI Logic is enabled with the Gemini Developer API.',
      stopsRun: true,
      retryable: false,
    };
  }
  if (status === 429 || /RESOURCE_EXHAUSTED|quota|rate.?limit|too many requests/i.test(msg)) {
    return {
      kind: 'rate',
      title: 'Google Cloud is limiting how fast this app can send requests.',
      detail: 'The run is paused. Wait a minute, then press Resume.',
      stopsRun: true,
      retryable: true,
      retryAfterMs: retryDelayMs(e),
    };
  }
  if (status === 500 || status === 503 || /overloaded|unavailable|deadline/i.test(msg)) {
    return {
      kind: 'transient',
      title: 'Google Cloud is busy right now.',
      detail: 'The run is paused. Try again in a minute.',
      stopsRun: true,
      retryable: true,
    };
  }
  const plain = String(e.message ?? err).replace(/^AI: Error fetching from \S+?: /, '').replace(/\s*\(AI\/[\w-]+\)\s*$/, '');
  return { kind: 'other', title: 'The AI call failed.', detail: plain.length > 240 ? plain.slice(0, plain.lastIndexOf(' ', 240)) + '…' : plain, stopsRun: false, retryable: false };
}

/** Thrown out of a review when the problem would hit every following call, so the run pauses instead of failing item by item. */
export class CloudStopError extends Error {
  readonly info: Classified;
  constructor(info: Classified) {
    super(`${info.title} ${info.detail}`);
    this.info = info;
    this.name = 'CloudStopError';
  }
}

const sleep = (ms: number) => new Promise((res) => setTimeout(res, ms));

/** Run a call, retrying rate limits and transient errors a few times with backoff. Other errors are thrown at once. */
export async function withRetry<T>(call: () => Promise<T>, retries = 3): Promise<T> {
  for (let i = 0; ; i++) {
    try {
      return await call();
    } catch (err) {
      const c = classifyAIError(err);
      if (!c.retryable || i >= retries) throw err;
      await sleep(Math.min(c.retryAfterMs ?? 2000 * 2 ** i, 30_000));
    }
  }
}

/** Message for any caught error: the classified title and detail. */
export function describeError(err: unknown, fallbackTitle = 'The AI call failed.'): { title: string; detail: string } {
  const c = err instanceof CloudStopError ? err.info : classifyAIError(err);
  return { title: c.kind === 'other' ? fallbackTitle : c.title, detail: c.detail };
}

/** Per-email on-device failures (too slow, over-long or malformed answer): worth one retry, then the attorney. */
export const isPerEmailDeviceFailure = (err: unknown) =>
  /exceeded output limits|QuotaExceeded|timed out|TimeoutError|AbortError|aborted|JSON|Unexpected (token|end)|parse/i.test(String((err as Error)?.message ?? err) + ' ' + String((err as Error)?.name ?? ''));

/** The on-device model itself stopped (unavailable, evicted, crashed): pause the run rather than fail every email. */
export const deviceStopped = (err: unknown): Classified => ({
  kind: 'device',
  title: 'The on-device model stopped answering.',
  detail: `Review is paused; nothing was sent anywhere. Check that chrome://on-device-internals shows the model as ready, then press Resume. (${String((err as Error)?.message ?? err).slice(0, 140)})`,
  stopsRun: true,
  retryable: false,
});
