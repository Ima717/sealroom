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
const reviewJsonSchema = {
  type: 'object',
  properties: {
    responsive: { type: 'string', enum: ['yes', 'no', 'unsure'] },
    categories: { type: 'array', items: { type: 'string' } },
    hot: { type: 'boolean' },
    evidence_quote: { type: 'string' },
    privilege_log_line: { type: 'string' },
    reason: { type: 'string' },
  },
  required: ['responsive', 'categories', 'hot', 'evidence_quote', 'privilege_log_line', 'reason'],
};

const reviewSystemPrompt =
  'You do first-pass document review for a lawyer. You receive a review protocol and ONE email. ' +
  'Answer only from the email. "responsive" is "yes" if the email matches any protocol category, "no" if it clearly matches none, "unsure" if in doubt. ' +
  '"categories" lists the matching category ids. "hot" is true only if the email itself is strong evidence for a hot indicator, ' +
  'such as a direct instruction, admission or threat written in it; ordinary scheduling, routine paperwork or a passing mention of the topic is not hot. ' +
  '"evidence_quote" must be copied EXACTLY, word for word, from the email body (one sentence or phrase); use "" if responsive is "no". ' +
  '"privilege_log_line": if the email is marked PRIVILEGED, a short neutral topic phrase starting with "regarding" (for example "regarding scheduling a call about the wage claim"), with no dates, no names and no legal advice; otherwise "". ' +
  '"reason": at most 20 words.';

const onDeviceParams = {
  createOptions: {
    expectedInputs: [{ type: 'text' as const, languages: ['en'] }],
    expectedOutputs: [{ type: 'text' as const, languages: ['en'] }],
    initialPrompts: [{ role: 'system' as const, content: [{ type: 'text' as const, value: reviewSystemPrompt }] }],
  },
  promptOptions: { responseConstraint: reviewJsonSchema },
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
