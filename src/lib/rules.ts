// Deterministic parts of the review: privilege rule, token estimate and splitting, quote check,
// placeholder masking. No model involved, so these are exact and explainable.
import type { Email, Matter, Protocol } from './types';

const lower = (s: string) => s.toLowerCase();

/** Privileged if any participant is our counsel (by name or email domain). */
export function privilegeRule(email: Email, matter: Matter): { privileged: boolean; atRisk: boolean } {
  const participants = [email.from, ...email.to, ...email.cc].map(lower);
  const isCounsel = (p: string) =>
    matter.counselDomains.some((d) => d && p.includes('@' + lower(d))) ||
    matter.counselNames.some((n) => n && p.includes(lower(n)));
  const counselInvolved = participants.some(isCounsel);
  // A counsel email forwarded to an outside address may have lost privilege: a human decides.
  const forwarded = /^\s*(fwd?|fw):/i.test(email.subject) || /-{2,}\s*forwarded message/i.test(email.body);
  const mentionsCounselInBody = matter.counselDomains.some((d) => d && lower(email.body).includes('@' + lower(d)));
  const recipientsAllCounselOrClient = [...email.to, ...email.cc].every((p) => isCounsel(lower(p)));
  if (counselInvolved) return { privileged: true, atRisk: false };
  if (forwarded && mentionsCounselInBody && !recipientsAllCounselOrClient) return { privileged: true, atRisk: true };
  return { privileged: false, atRisk: false };
}

/** Who wrote to whom, from the headers, for the privilege log. The mailbox is the client's. */
export function privilegeDirection(email: Email, matter: Matter, atRisk: boolean): string {
  if (atRisk) return "Email from client forwarding counsel's communication to a non-counsel recipient";
  const isCounsel = (p: string) =>
    matter.counselDomains.some((d) => d && lower(p).includes('@' + lower(d))) || matter.counselNames.some((n) => n && lower(p).includes(lower(n)));
  return isCounsel(email.from) ? 'Email from counsel to client' : 'Email from client to counsel';
}

const PLACEHOLDER_TOPIC = 'regarding the representation (description to be completed by the attorney)';
export const isPlaceholderLine = (line: string) => line.includes('to be completed by the attorney');

/** One consistent privilege-log line: "<direction> regarding <topic>." No dates (the Date column has them), no names. */
export function privilegeLogLine(direction: string, topic: string | undefined): string {
  let t = (topic ?? '').trim().replace(/\.+$/, '');
  t = t.replace(/\b(on |dated )?(\d{4}-\d{2}-\d{2}|\d{1,2} [A-Z][a-z]{2,8} \d{4}|[A-Z][a-z]{2,8} \d{1,2},? \d{4})\b/g, '').replace(/\s{2,}/g, ' ').trim();
  t = t.replace(/[\s,;:.]+$/, '');
  const i = t.toLowerCase().indexOf('regarding ');
  const re = t.search(/\bre:\s*/i);
  if (i >= 0) t = 'regarding ' + t.slice(i + 'regarding '.length);
  else if (re >= 0) t = 'regarding ' + t.slice(re).replace(/^re:\s*/i, '');
  else if (t) t = 'regarding ' + t.charAt(0).toLowerCase() + t.slice(1);
  return `${direction} ${t || PLACEHOLDER_TOPIC}.`;
}

/** countTokens is not available in hybrid mode, so we estimate: ~3.5 characters per token for English. */
export const estimateTokens = (s: string) => Math.ceil(s.length / 3.5);

export const BUDGET = { protocol: 1200, body: 3500, total: 6000 };

/** Split a long body at paragraph boundaries so each chunk fits the on-device budget. */
export function splitBody(body: string, maxTokens = BUDGET.body): string[] {
  if (estimateTokens(body) <= maxTokens) return [body];
  const paras = body.split(/\n\s*\n/);
  const chunks: string[] = [];
  let cur = '';
  for (const p of paras) {
    const next = cur ? cur + '\n\n' + p : p;
    if (estimateTokens(next) > maxTokens && cur) {
      chunks.push(cur);
      cur = p;
    } else cur = next;
  }
  if (cur) chunks.push(cur);
  // A single giant paragraph: hard-split by characters.
  return chunks.flatMap((c) => {
    if (estimateTokens(c) <= maxTokens) return [c];
    const size = Math.floor(maxTokens * 3.5);
    const parts: string[] = [];
    for (let i = 0; i < c.length; i += size) parts.push(c.slice(i, i + size));
    return parts;
  });
}

/** Keep only the protocol categories relevant to this email, so the prompt stays inside Nano's window. */
/**
 * Every category goes into the prompt when it fits, so the model sees the whole checklist (keeping only
 * categories whose key terms appear made Nano miss obvious ones). Over budget, categories whose terms
 * appear are kept first.
 */
export function trimProtocol(protocol: Protocol, email: Email): Protocol {
  const hit = (c: Protocol['categories'][number]) => keyTermsIn(email, [c]).length > 0;
  let cats = [...protocol.categories.filter(hit), ...protocol.categories.filter((c) => !hit(c))];
  const json = () => JSON.stringify({ ...protocol, categories: cats });
  while (estimateTokens(json()) > BUDGET.protocol && cats.length > 1) cats = cats.slice(0, -1);
  // Keep the checklist's own order for the model.
  const keep = new Set(cats.map((c) => c.id));
  return { ...protocol, categories: protocol.categories.filter((c) => keep.has(c.id)) };
}

const wordRe = (t: string) => new RegExp(`(^|[^a-z0-9])${t.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}($|[^a-z0-9])`);

/** Checklist key terms found in an email as whole words (so "hr" doesn't match "three"). */
export function keyTermsIn(email: Email, categories: Protocol['categories'], where: 'all' | 'subject' = 'all'): string[] {
  const text = lower(where === 'subject' ? email.subject : email.subject + ' ' + email.body);
  const found = new Set<string>();
  for (const c of categories) for (const t of c.key_terms) if (t && t.trim().length > 1 && wordRe(t.trim()).test(text)) found.add(t.trim().toLowerCase());
  return [...found];
}

/**
 * Keyword safety net: the model said "not responsive", but the email names two or more checklist terms, or
 * one in its subject line. Such emails go to the attorney instead of the "not responsive" pile.
 */
export function keywordNet(email: Email, protocol: Protocol): string[] {
  const all = keyTermsIn(email, protocol.categories);
  return all.length >= 2 || keyTermsIn(email, protocol.categories, 'subject').length ? all : [];
}

const norm = (s: string) => s.toLowerCase().replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/\s+/g, ' ').trim();

/** The model's quote must appear verbatim (after whitespace/quote normalisation) in the email. */
export function quoteVerified(quote: string, email: Email): boolean {
  const q = norm(quote);
  if (q.length < 6) return false;
  return norm(email.subject + ' ' + email.body).includes(q);
}

/** Replace hidden names with stable placeholders before anything is sent to the cloud. */
export function maskNames(text: string, hiddenNames: string[]): { masked: string; map: Record<string, string> } {
  const map: Record<string, string> = {};
  let masked = text;
  const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const names = hiddenNames.filter(Boolean);
  // Full names first, then each distinctive word of a name (e.g. a surname on its own), same placeholder.
  const terms: { term: string; ph: string }[] = [];
  names.forEach((name, i) => {
    const ph = `[NAME_${i + 1}]`;
    map[ph] = name;
    terms.push({ term: name, ph });
    name.split(/\s+/).filter((w) => w.length >= 3 && /^[A-Z]/.test(w) && !/^(Inc|Ltd|LLC|Co|The)\.?$/.test(w)).forEach((w) => terms.push({ term: w, ph }));
  });
  terms
    .sort((a, b) => b.term.length - a.term.length)
    .forEach(({ term, ph }) => {
      masked = masked.replace(new RegExp(`\\b${esc(term)}\\b`, 'g'), ph);
    });
  return { masked, map };
}

export function unmask(text: string, map: Record<string, string>): string {
  return Object.entries(map).reduce((t, [ph, name]) => t.split(ph).join(name), text);
}

/** Outside the protocol's global date range → not responsive by rule (no model call needed). */
export function outsideDateRange(email: Email, protocol: Protocol): boolean {
  const d = Date.parse(email.date);
  const from = Date.parse(protocol.global_date_from);
  const to = Date.parse(protocol.global_date_to);
  if (Number.isNaN(d) || Number.isNaN(from) || Number.isNaN(to)) return false;
  return d < from || d > to + 864e5;
}
