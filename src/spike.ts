// Sunday-morning spike: is Nano good and fast enough for call B? Run before building screens.
import { checkDevice, prepareDevice } from './lib/device';
import { parseEml } from './lib/eml';
import { evaluate } from './lib/evaluate';
import { reviewEmail } from './lib/review';
import type { GoldLabel, ReviewResult } from './lib/types';
import { sampleMatter, sampleProtocol } from './sampleProtocol';

const $ = (id: string) => document.getElementById(id)!;
const status = $('status');
const runBtn = $('run') as HTMLButtonElement;

async function refresh() {
  const s = await checkDevice();
  status.textContent =
    s.state === 'ready' ? 'On-device model: ready.' :
    s.state === 'downloadable' ? 'On-device model: downloadable. Click "Prepare".' :
    s.state === 'downloading' ? 'On-device model: downloading…' :
    s.state === 'unsupported' ? `On-device model: not available. ${s.detail}` : 'Checking…';
  runBtn.disabled = s.state !== 'ready';
  ($('prepare') as HTMLButtonElement).disabled = s.state === 'ready' || s.state === 'unsupported' || s.state === 'checking';
}

$('prepare').addEventListener('click', async () => {
  try {
    await prepareDevice((p) => (status.textContent = `Downloading on-device model: ${Math.round(p * 100)}%`));
  } catch (e) {
    status.textContent = 'Prepare failed: ' + String(e);
  }
  refresh();
});

runBtn.addEventListener('click', async () => {
  runBtn.disabled = true;
  const labels: GoldLabel[] = await (await fetch('/sample/labels.json')).json();
  // A fixed, mixed subset: every privileged and hot email in the first 30 ids plus the rest in order.
  const ids = labels.slice(0, 30).map((l) => l.id);
  // Spike uses the client path (ONLY_ON_DEVICE) to test exactly what client matters will use.
  const matter = { ...sampleMatter, isSample: false };
  const results: ReviewResult[] = [];
  const rows = $('rows');
  for (const id of ids) {
    const raw = await (await fetch(`/sample/emails/${id}`)).text();
    const email = await parseEml(raw, id);
    const r = await reviewEmail(email, matter, sampleProtocol, 0);
    results.push(r);
    const g = labels.find((l) => l.id === id)!;
    const goldTxt = g.privileged ? 'privileged' : g.responsive ? `resp ${g.categories.join(',')}${g.hot ? ' HOT' : ''}` : 'no';
    const nanoTxt = r.privileged ? `privileged (rule)` : `${r.responsive} ${r.categories.join(',')}${r.hot ? ' HOT' : ''}`;
    const right = g.privileged ? r.privileged : g.responsive ? r.responsive !== 'no' : r.responsive === 'no';
    const tr = document.createElement('tr');
    tr.innerHTML = `<td>${id}<div class="muted">${email.subject}</div></td><td>${goldTxt}</td><td class="${right ? 'ok' : 'bad'}">${nanoTxt}</td><td>${r.evidenceQuote ? (r.quoteVerified ? 'yes' : 'NO') : '-'}</td><td>${r.engines.join('+')}</td><td>${(r.ms / 1000).toFixed(1)}</td><td class="muted">${r.error ?? r.reason}</td>`;
    rows.appendChild(tr);
    const m = evaluate(results, labels);
    $('summary').textContent = `${results.length}/30 done · responsive recall ${fmt(m.responsiveRecall)} · precision ${fmt(m.responsivePrecision)} · hot recall ${fmt(m.hotRecall)} · privileged recall ${fmt(m.privilegedRecall)} · ${m.secondsPerEmail?.toFixed(1) ?? '-'} s/email`;
  }
  runBtn.disabled = false;
});

const fmt = (x: number | null) => (x === null ? '-' : `${Math.round(x * 100)}%`);
refresh();
