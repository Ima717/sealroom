// Canary emails: "the cloud writes the exam, the laptop sits it."
// From the document requests alone (names already masked), the cloud writes short FICTIONAL emails with
// known labels. They are mixed unseen into every client review run on the device, never exported, and
// give each real matter a measured recall without any client text leaving the laptop.
import { getGenerativeModel, InferenceMode, Schema } from 'firebase/ai';
import { withRetry } from './aiErrors';
import { assertCloudBudget, countCloudCall, recordUsage } from './cloudBudget';
import { ai } from './firebase';
import { CLOUD_MODEL } from './models';
import { protocolPayload } from './review';
import type { Email, GoldLabel, Matter, Protocol } from './types';

const canarySchema = Schema.object({
  properties: {
    emails: Schema.array({
      items: Schema.object({
        properties: {
          from_role: Schema.string(),
          to_role: Schema.string(),
          date: Schema.string(),
          subject: Schema.string(),
          body: Schema.string(),
          responsive: Schema.boolean(),
          categories: Schema.array({ items: Schema.string() }),
          hot: Schema.boolean(),
        },
      }),
    }),
  },
});

const canaryModel = getGenerativeModel(ai, {
  mode: InferenceMode.ONLY_IN_CLOUD,
  inCloudParams: {
    model: CLOUD_MODEL,
    generationConfig: { responseMimeType: 'application/json', responseSchema: canarySchema, temperature: 0.9 },
  },
});

export const CANARY_PREFIX = 'canary-';

export async function buildCanaries(matter: Matter, protocol: Protocol, n = 24): Promise<{ emails: Email[]; labels: GoldLabel[] }> {
  const { masked } = protocolPayload(matter);
  const ids = protocol.categories.map((c) => c.id).join(', ');
  const prompt =
    `Write ${n} short, realistic, entirely FICTIONAL personal emails that a worker in this kind of case might have in their mailbox. ` +
    `About half must be responsive to the document requests below (category ids: ${ids}), a few of those "hot" (strong evidence), ` +
    `and the rest plainly not responsive (family, shopping, newsletters) but sometimes sharing surface words with the requests. ` +
    `Use invented first names only, dates within ${protocol.global_date_from} to ${protocol.global_date_to}, 2–6 sentences each. ` +
    `Label each email truthfully.\n\n${masked}`;
  assertCloudBudget();
  const r = await withRetry(() => canaryModel.generateContent(prompt));
  countCloudCall();
  recordUsage(r.response.usageMetadata);
  const parsed = JSON.parse(r.response.text()) as {
    emails: { from_role: string; to_role: string; date: string; subject: string; body: string; responsive: boolean; categories: string[]; hot: boolean }[];
  };
  const emails: Email[] = [];
  const labels: GoldLabel[] = [];
  parsed.emails.forEach((e, i) => {
    const id = `${CANARY_PREFIX}${String(i + 1).padStart(2, '0')}`;
    emails.push({
      id,
      from: `${e.from_role} <${e.from_role.toLowerCase().replace(/[^a-z]+/g, '.')}@canary.example>`,
      to: [`${e.to_role} <${e.to_role.toLowerCase().replace(/[^a-z]+/g, '.')}@canary.example>`],
      cc: [],
      date: new Date(Date.parse(e.date) || Date.now()).toISOString(),
      subject: e.subject,
      body: e.body,
      attachments: [],
    });
    labels.push({ id, responsive: e.responsive, categories: e.categories ?? [], hot: !!e.hot, privileged: false, at_risk: false });
  });
  return { emails, labels };
}

/** Insert canaries at random positions so they are indistinguishable in the queue order. */
export function mixIn<T>(items: T[], canaries: T[]): T[] {
  const out = [...items];
  for (const c of canaries) out.splice(Math.floor(Math.random() * (out.length + 1)), 0, c);
  return out;
}

export const isCanary = (id: string) => id.startsWith(CANARY_PREFIX);
