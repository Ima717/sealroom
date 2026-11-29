// The three model instances. Firebase AI Logic: one GenerativeModel per configuration.
//
// Routing rule (the reason the app exists):
//   protocolModel  ONLY_IN_CLOUD     reads the other side's document requests (no client documents)
//   reviewModel    ONLY_ON_DEVICE    reads CLIENT emails. Never falls back to the cloud: before Nano is
//                                    ready it waits or throws. PREFER_ON_DEVICE would silently use the cloud.
//   sampleModel    PREFER_ON_DEVICE  reads the FICTIONAL sample case, so judges without Nano can still
//                                    run the full flow in the cloud (badges show IN_CLOUD).
import { getGenerativeModel, InferenceMode, Schema, type GenerativeModel } from 'firebase/ai';
import { ai } from './firebase';

// Measured live on 29 Nov 2026 for the checklist call: gemini-3.5-flash-lite 3.4 s, gemini-3.8-flash 23–46 s (it thinks first)
// with the same quality of checklist, so the fast model builds the checklist too. Both are stable, billing not required.
export const CLOUD_MODEL = 'gemini-3.5-flash-lite';

export const protocolSchema = Schema.object({
  properties: {
    categories: Schema.array({
      items: Schema.object({
        properties: {
          id: Schema.string(),
          request_no: Schema.string(),
          label: Schema.string(),
          definition: Schema.string(),
          include: Schema.array({ items: Schema.string() }),
          exclude: Schema.array({ items: Schema.string() }),
          key_terms: Schema.array({ items: Schema.string() }),
          date_from: Schema.string(),
          date_to: Schema.string(),
        },
      }),
    }),
    hot_indicators: Schema.array({ items: Schema.string() }),
    global_date_from: Schema.string(),
    global_date_to: Schema.string(),
  },
});

// JSON Schema for the on-device review answer (Prompt API responseConstraint) and the cloud fallback.
/** Cloud-side schema for the sample's fallback (Gemini enforces it server-side). */
const reviewJsonSchema = {
  type: 'object',
  properties: {
    reason: { type: 'string' },
    responsive: { type: 'string', enum: ['yes', 'no', 'unsure'] },
    categories: { type: 'array', items: { type: 'string' } },
    hot: { type: 'boolean' },
    evidence_quote: { type: 'string' },
    privilege_log_line: { type: 'string' },
  },
  required: ['reason', 'responsive', 'categories', 'hot', 'evidence_quote', 'privilege_log_line'],
};

/**
 * On-device schema, built per email from the checklist's category ids. It caps every string with a length
 * pattern and the list with maxItems, so Nano can't run on until Chrome's output limit (seen live: a 2-minute
 * stall ending in "The response exceeded output limits"). Field order is fixed: a short reason first, then
 * the decision. `strict` is the shorter variant used for the one retry.
 */
export function deviceReviewSchema(categoryIds: string[], strict = false) {
  const cap = (n: number) => ({ type: 'string', pattern: `^[^\\n]{0,${n}}$` });
  return {
    type: 'object',
    properties: {
      reason: cap(strict ? 60 : 120),
      responsive: { type: 'string', enum: ['yes', 'no', 'unsure'] },
      categories: { type: 'array', items: { type: 'string', enum: categoryIds.length ? categoryIds : ['none'] }, maxItems: Math.max(1, categoryIds.length) },
      hot: { type: 'boolean' },
      evidence_quote: cap(strict ? 120 : 200),
      privilege_log_line: cap(strict ? 80 : 120),
    },
    required: ['reason', 'responsive', 'categories', 'hot', 'evidence_quote', 'privilege_log_line'],
    additionalProperties: false,
  };
}

const reviewSystemPrompt =
  'You do first-pass document review for a lawyer. You receive a review protocol and ONE email. Answer only from the email, and keep every field short. ' +
  '"reason": at most 15 words saying what the email is about. ' +
  '"responsive": "yes" if the email relates to any protocol category, even briefly or indirectly; "no" only if it clearly relates to none; "unsure" if in doubt. ' +
  'First-pass review is inclusive: when torn between "yes" and "no", answer "unsure". ' +
  '"categories": the ids of every category the email relates to; it MUST be empty when "responsive" is "no". ' +
  '"hot": true only if the email itself contains a statement that matches one of the protocol\'s hot_indicators, such as a direct instruction, ' +
  'an admission or a threat written in it. A worker\'s own complaint or question is not hot by itself, but what a manager, HR or the employer writes in response can be; ' +
  'routine paperwork and scheduling are not hot. "hot" MUST be false when "responsive" is "no". ' +
  '"evidence_quote": one short sentence copied EXACTLY, word for word, from the email that supports the answer; "" if "responsive" is "no". ' +
  '"privilege_log_line": if the email is marked PRIVILEGED, a short neutral topic phrase starting with "regarding" (for example "regarding scheduling a call about the wage claim"), with no dates, no names and no legal advice; otherwise "".';

/** Prepended for the single retry after a timeout or an over-long answer. */
export const STRICT_PREFIX = 'Answer in as few words as possible. Every text field at most one short sentence.\n\n';

/**
 * Shared by both on-device-capable instances. Firebase's Chrome adapter keeps a reference to this object and
 * reads promptOptions on every call, so review.ts sets the per-email schema and abort signal here just before
 * each on-device call (one call at a time on the device).
 */
export const onDeviceParams: {
  createOptions: object;
  promptOptions: { responseConstraint: object; signal?: AbortSignal };
} = {
  createOptions: {
    expectedInputs: [{ type: 'text' as const, languages: ['en'] }],
    expectedOutputs: [{ type: 'text' as const, languages: ['en'] }],
    initialPrompts: [{ role: 'system' as const, content: [{ type: 'text' as const, value: reviewSystemPrompt }] }],
  },
  promptOptions: { responseConstraint: deviceReviewSchema([]) },
};

const cloudReviewParams = {
  model: 'gemini-3.5-flash-lite', // stable, billing not required; used only for the fictional sample when Nano is unavailable
  systemInstruction: reviewSystemPrompt,
  generationConfig: { responseMimeType: 'application/json', responseJsonSchema: reviewJsonSchema },
};

export const protocolModel: GenerativeModel = getGenerativeModel(ai, {
  mode: InferenceMode.ONLY_IN_CLOUD,
  inCloudParams: {
    model: CLOUD_MODEL,
    generationConfig: { responseMimeType: 'application/json', responseSchema: protocolSchema },
  },
});

export const reviewModel: GenerativeModel = getGenerativeModel(ai, {
  mode: InferenceMode.ONLY_ON_DEVICE,
  onDeviceParams,
});

export const sampleModel: GenerativeModel = getGenerativeModel(ai, {
  mode: InferenceMode.PREFER_ON_DEVICE,
  onDeviceParams,
  inCloudParams: cloudReviewParams,
});
