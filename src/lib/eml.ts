// Parse .eml files (and a Gmail/Thunderbird .mbox) locally in the browser. No network.
import PostalMime from 'postal-mime';
import type { Email } from './types';

const addr = (a: { name?: string; address?: string } | undefined) =>
  a ? (a.name ? `${a.name} <${a.address ?? ''}>` : a.address ?? '') : '';

export async function parseEml(raw: string | ArrayBuffer, id: string): Promise<Email> {
  const m = await PostalMime.parse(raw);
  const list = (xs?: { name?: string; address?: string }[]) => (xs ?? []).map(addr);
  return {
    id,
    from: addr(m.from),
    to: list(m.to),
    cc: list(m.cc),
    date: m.date ? new Date(m.date).toISOString() : '',
    subject: m.subject ?? '(no subject)',
    body: (m.text ?? (m.html ? m.html.replace(/<[^>]+>/g, ' ') : '')).trim(),
    attachments: (m.attachments ?? []).map((a) => a.filename ?? 'attachment'),
  };
}

/** Split an mbox file into individual raw messages ("From " separator lines). */
export function splitMbox(text: string): string[] {
  return text
    .split(/^From .*\r?\n/m)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

export async function parseFiles(files: File[]): Promise<{ emails: Email[]; unreadable: string[] }> {
  const emails: Email[] = [];
  const unreadable: string[] = [];
  for (const f of files) {
    try {
      if (/\.mbox$/i.test(f.name)) {
        const parts = splitMbox(await f.text());
        for (let i = 0; i < parts.length; i++) emails.push(await parseEml(parts[i], `${f.name}#${i + 1}`));
      } else if (/\.eml$/i.test(f.name)) {
        emails.push(await parseEml(await f.arrayBuffer(), f.name));
      } else {
        unreadable.push(f.name);
      }
    } catch {
      unreadable.push(f.name);
    }
  }
  emails.sort((a, b) => a.date.localeCompare(b.date));
  return { emails, unreadable };
}
