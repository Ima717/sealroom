// The two AI call types: build the protocol (cloud) and review one email (on-device).
import { InferenceSource, type GenerateContentResult, type GenerativeModel } from 'firebase/ai';
import { classifyAIError, CloudStopError, describeError, deviceStopped, isPerEmailDeviceFailure, withRetry } from './aiErrors';
import { assertCloudBudget, CloudLimitError, cloudBudgetLeft, countCloudCall, recordUsage } from './cloudBudget';
import { deviceReviewSchema, onDeviceParams, protocolModel, reviewModel, sampleModel, STRICT_PREFIX } from './models';
import {
  BUDGET,
  estimateTokens,
  keywordNet,
  maskNames,
  outsideDateRange,
  privilegeDirection,
  privilegeLogLine,
  privilegeRule,
  quoteVerified,
  splitBody,
  trimProtocol,
  unmask,
} from './rules';
import type { Email, Engine, Matter, Protocol, ReviewResult } from './types';

const engineOf = (r: GenerateContentResult): Engine => {
  const engine: Engine = r.response.inferenceSource === InferenceSource.ON_DEVICE ? 'ON_DEVICE' : 'IN_CLOUD';
  if (engine === 'IN_CLOUD') {
    countCloudCall();
    recordUsage(r.response.usageMetadata);
  }
  return engine;
};

// Keep cloud calls under the per-user quota (100 a minute): call starts are spaced at least 0.62 s apart (at most
// ~97 a minute), even when two reviews run side by side. Each caller reserves its slot before waiting.
const CLOUD_GAP_MS = 620;
let lastWasDevice = false; // the sample on a laptop with Nano answers on-device: no pacing needed
let deviceWarm = false; // the first on-device answer of a page also loads the model
let consecutiveDeviceFailures = 0;
// After an unexplained device error (seen live: Chrome's model process crashed), Chrome restarts the model and
// loads it onto the GPU again, so the next answer gets the long first-answer limit.
let deviceReloading = false;
let lastDeviceError: unknown = null;
let nextSlot = 0;
/** Waits for this call's slot; returns how long it waited (left out of the email's timing). */
const paceCloud = async (): Promise<number> => {
  const now = performance.now();
  const slot = Math.max(now, nextSlot);
  nextSlot = slot + CLOUD_GAP_MS;
  if (slot > now) await new Promise((res) => setTimeout(res, slot - now));
  return slot - now;
};

/** Exactly what call A will send: the requests and issue summary with hidden names replaced. */
export function protocolPayload(matter: Matter) {
  const raw = `DOCUMENT REQUESTS\n${matter.requests.trim()}\n\nCASE ISSUES\n${matter.issues.trim()}`;
  return maskNames(raw, matter.hiddenNames);
}

const protocolInstruction =
  'You are helping a litigation team prepare a first-pass document review. Turn the document requests below into a review protocol: ' +
  'one category per request (id like "R1"), with a plain definition, include/exclude examples, key terms an email might contain (single words or short phrases, lower case), ' +
  'and the date range (ISO dates; use the global range if a request has none). Add hot indicators: kinds of statements that would be especially strong evidence. ' +
  'Placeholders like [NAME_1] stand for real names; keep them as they are. ' +
  'Keep it short: a one-sentence definition, at most 2 include and 2 exclude examples of a few words each, 6 to 10 key terms, and at most 5 hot indicators.\n\n';

export async function buildProtocol(matter: Matter): Promise<{ protocol: Protocol; engine: Engine }> {
  const { masked, map } = protocolPayload(matter);
  assertCloudBudget();
  const r = await withRetry(() => protocolModel.generateContent(protocolInstruction + masked));
  const protocol = JSON.parse(unmask(r.response.text(), map)) as Protocol;
  return { protocol, engine: engineOf(r) };
}

/** Runs `call` with an abort signal that fires after `ms`; rejects with "timed out" if it hasn't settled. */
async function withTimeout<T>(ms: number, call: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const ctl = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      ctl.abort();
      reject(new Error(`On-device answer timed out after ${ms / 1000} s`));
    }, ms);
  });
  try {
    return await Promise.race([call(ctl.signal), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

/** Used only if a privileged result somehow has no line; neutral by design, and visibly a placeholder. */
export const FALLBACK_LOG_LINE = privilegeLogLine('Email between client and counsel', undefined);

interface RawAnswer {
  responsive: 'yes' | 'no' | 'unsure';
  categories: string[];
  hot: boolean;
  evidence_quote: string;
  privilege_log_line: string;
  reason: string;
}

function prompt(protocol: Protocol, email: Email, chunk: string, privileged: boolean, part?: string) {
  return [
    `REVIEW PROTOCOL\n${JSON.stringify(trimProtocol(protocol, email))}`,
    `EMAIL${part ? ` (${part})` : ''}${privileged ? ' — PRIVILEGED (communication with our counsel)' : ''}`,
    `Date: ${email.date}\nFrom: ${email.from}\nTo: ${email.to.join(', ')}\nSubject: ${email.subject}\n\n${chunk}`,
  ].join('\n\n');
}

/**
 * Review one email. For client matters this uses reviewModel (ONLY_ON_DEVICE): it never falls back to the cloud.
 * For the fictional sample it uses sampleModel (PREFER_ON_DEVICE).
 */
export async function reviewEmail(email: Email, matter: Matter, protocol: Protocol): Promise<ReviewResult> {
  const t0 = performance.now();
  // Once this tab's cloud allowance is used up, the sample also runs on-device only (no cloud fallback).
  const model: GenerativeModel = matter.isSample && cloudBudgetLeft() > 0 ? sampleModel : reviewModel;
  const mayUseCloud = model === sampleModel;
  const { privileged, atRisk } = privilegeRule(email, matter);
  const base: ReviewResult = {
    id: email.id,
    responsive: 'no',
    categories: [],
    hot: false,
    privileged,
    atRisk,
    evidenceQuote: '',
    quoteVerified: false,
    privilegeLogLine: privileged ? privilegeLogLine(privilegeDirection(email, matter, atRisk), undefined) : '',
    reason: '',
    engines: privileged ? ['RULE'] : [],
    needsAttorney: false,
    attorneyReason: '',
    spotCheck: false,
    ms: 0,
  };

  if (outsideDateRange(email, protocol) && !privileged) {
    return { ...base, reason: 'Outside the requested date range (rule).', engines: ['RULE'], ms: performance.now() - t0 };
  }

  let waited = 0;
  const chunks = splitBody(email.body, BUDGET.body);
  const answers: RawAnswer[] = [];
  const engines = new Set<Engine>(base.engines);
  const categoryIds = protocol.categories.map((c) => c.id);
  let deviceFailure = '';
  let unknownDeviceError = false;
  try {
    for (let i = 0; i < chunks.length; i++) {
      const p = prompt(protocol, email, chunks[i], privileged, chunks.length > 1 ? `part ${i + 1} of ${chunks.length}` : undefined);
      if (estimateTokens(p) > BUDGET.total) {
        deviceFailure = 'could not fit this email in its input limit';
        break;
      }
      if (mayUseCloud && !lastWasDevice) waited += await paceCloud();
      // On the device: a time limit and one stricter retry, so one email can never stall the run.
      let answer: RawAnswer | null = null;
      for (const strict of [false, true]) {
        try {
          // The first on-device answer of a page also loads the model onto the GPU (seen live: ~20 s), so it gets longer.
          const limit = !deviceWarm ? 60_000 : strict ? 15_000 : 20_000;
          const r = await withTimeout(limit, (signal) => {
            onDeviceParams.promptOptions = { responseConstraint: deviceReviewSchema(categoryIds, strict), signal };
            const text = strict ? STRICT_PREFIX + p : p;
            return mayUseCloud ? withRetry(() => model.generateContent(text)) : model.generateContent(text);
          });
          const engine = engineOf(r);
          lastWasDevice = engine === 'ON_DEVICE';
          if (lastWasDevice) { deviceWarm = true; deviceReloading = false; }
          engines.add(engine);
          answer = JSON.parse(r.response.text()) as RawAnswer;
          break;
        } catch (err) {
          const onCloud = mayUseCloud && !lastWasDevice;
          // Cloud failures keep their own handling (pause on credit, rate limit, App Check...).
          if (onCloud && !isPerEmailDeviceFailure(err)) throw err;
          // On the device, any failure counts against this email only: wait a moment (an aborted answer may
          // still be winding down), retry once, then send the email to the attorney.
          lastDeviceError = err;
          const timedOut = /timed out/i.test(String(err));
          // Still no answer after a restart gets the full load time: the model itself is down, which counts towards a pause.
          unknownDeviceError = !isPerEmailDeviceFailure(err) || (deviceReloading && timedOut);
          if (!isPerEmailDeviceFailure(err)) { deviceWarm = false; deviceReloading = true; }
          deviceFailure = timedOut && deviceReloading ? 'stopped and, after Chrome restarted it, did not answer in time'
            : timedOut ? 'took too long to answer, twice'
            : /output limits/i.test(String(err)) ? 'gave an over-long answer, twice'
            : unknownDeviceError ? `returned an error twice (${String((err as Error)?.message ?? err).slice(0, 80)})`
            : 'gave an unreadable answer, twice';
          if (!strict) await new Promise((res) => setTimeout(res, deviceReloading ? 2000 : 750));
        }
      }
      if (!answer) break;
      answers.push(answer);
    }
  } catch (e) {
    // Problems that would hit every following cloud call (no credit, rate limit, App Check, offline) pause the run
    // instead of filling the attorney queue with errors. The email stays unreviewed, so Resume picks it up.
    if (mayUseCloud && !lastWasDevice) {
      const c = classifyAIError(e);
      if (c.stopsRun) throw new CloudStopError(c);
    } else if (matter.isSample && cloudBudgetLeft() === 0) {
      throw new CloudStopError(classifyAIError(new CloudLimitError()));
    } else {
      // The device model itself failed (not one email): pause instead of failing every email.
      throw new CloudStopError(deviceStopped(e));
    }
    return {
      ...base,
      responsive: 'unsure',
      engines: [...engines],
      needsAttorney: true,
      attorneyReason: (() => {
        const d = describeError(e, 'The model could not read this email.');
        return `Not read: ${d.title} ${d.detail}`.trim();
      })(),
      error: String(e),
      ms: performance.now() - t0 - waited,
    };
  }

  // Twice too slow, over-long or failing on the same email: it goes to the attorney, never "not read".
  // Only if the device fails on three emails in a row does the run pause (the model itself has stopped).
  if (deviceFailure && answers.length < chunks.length) {
    consecutiveDeviceFailures = unknownDeviceError ? consecutiveDeviceFailures + 1 : 0;
    if (consecutiveDeviceFailures >= 3) {
      consecutiveDeviceFailures = 0;
      throw new CloudStopError(deviceStopped(lastDeviceError));
    }
    return {
      ...base,
      responsive: 'unsure',
      engines: [...engines],
      needsAttorney: true,
      attorneyReason: `The model ${deviceFailure}, so this email goes to the attorney.`,
      reason: '',
      ms: performance.now() - t0 - waited,
    };
  }

  consecutiveDeviceFailures = 0;

  // Consistency: "no" can't come with request numbers or a hot flag. Such answers are treated as unsure.
  let inconsistent = false;
  for (const a of answers) {
    a.categories = (a.categories ?? []).filter((c) => categoryIds.includes(c));
    if (a.responsive === 'no' && (a.categories.length || a.hot)) {
      a.responsive = 'unsure';
      a.hot = false;
      inconsistent = true;
    }
  }

  // Merge chunk answers: yes beats unsure beats no; hot if any; first verified quote wins.
  const responsive = answers.some((a) => a.responsive === 'yes') ? 'yes' : answers.some((a) => a.responsive === 'unsure') ? 'unsure' : 'no';
  const categories = [...new Set(answers.flatMap((a) => a.categories ?? []))];
  const hot = answers.some((a) => a.hot);
  const quoted = answers.map((a) => a.evidence_quote).find((q) => q && quoteVerified(q, email)) ?? answers.find((a) => a.evidence_quote)?.evidence_quote ?? '';
  const verified = quoted ? quoteVerified(quoted, email) : false;
  const result: ReviewResult = {
    ...base,
    responsive,
    categories,
    hot,
    evidenceQuote: quoted,
    quoteVerified: verified,
    privilegeLogLine: privileged ? privilegeLogLine(privilegeDirection(email, matter, atRisk), answers.find((a) => a.privilege_log_line?.trim())?.privilege_log_line) : '',
    reason: answers.map((a) => a.reason).filter(Boolean)[0] ?? '',
    engines: [...engines],
    ms: performance.now() - t0 - waited,
  };

  // Safety rules (code, not model). Privileged emails are withheld and logged, so the quote rule applies to the rest.
  if (result.responsive === 'yes' && !verified && !privileged) {
    result.responsive = 'unsure';
    result.needsAttorney = true;
    result.attorneyReason = 'Evidence quote not found in the email.';
  } else if (result.responsive === 'yes' && !result.categories.length && !privileged) {
    result.needsAttorney = true;
    result.attorneyReason = 'Marked responsive without a request number.';
  } else if (result.responsive === 'unsure') {
    result.needsAttorney = true;
    result.attorneyReason = inconsistent ? 'The model contradicted itself (not responsive, but with request numbers or hot).' : 'The model was unsure.';
  } else if (result.responsive === 'no' && !privileged) {
    // Keyword safety net (code, not model).
    const terms = keywordNet(email, protocol);
    if (terms.length) {
      result.responsive = 'unsure';
      result.needsAttorney = true;
      result.keywordNet = true;
      result.attorneyReason = `Model said not responsive, but the email mentions checklist terms: ${terms.slice(0, 4).join(', ')}.`;
    }
  }
  if (atRisk) {
    result.needsAttorney = true;
    result.attorneyReason = 'Counsel email forwarded outside: privilege may be at risk.';
  }
  return result;
}

/**
 * Spot-check: once a run is complete, exactly 10% (rounded up) of the not-responsive pile, picked at random,
 * goes to the attorney queue. Done at the end so the share is exact, not left to chance per email.
 * Returns the ids to flag (empty if the pile already has its share).
 */
export function pickSpotChecks(results: ReviewResult[], rate = SPOT_CHECK_RATE): string[] {
  const pile = results.filter((r) => r.responsive === 'no' && !r.privileged && !r.error && !r.needsAttorney);
  const already = results.filter((r) => r.spotCheck).length;
  const want = Math.ceil((pile.length + already) * rate) - already;
  if (want <= 0) return [];
  const shuffled = pile.map((r) => ({ r, k: Math.random() })).sort((a, b) => a.k - b.k).map((x) => x.r);
  return shuffled.slice(0, want).map((r) => r.id);
}

export const SPOT_CHECK_RATE = 0.1;
