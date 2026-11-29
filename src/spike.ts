// Sunday-morning spike: is Nano good and fast enough for call B? Run before building screens.
import { checkDevice, prepareDevice } from './lib/device';
import { parseEml } from './lib/eml';
import { evaluate } from './lib/evaluate';
import { buildProtocol, reviewEmail } from './lib/review';
import type { GoldLabel, Protocol, ReviewResult } from './lib/types';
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
  const ids = labels.slice(0, 30).map((l) => l.id);
  // The spike uses the client path (ONLY_ON_DEVICE), exactly what client matters use.
  const matter = { ...sampleMatter, isSample: false, requests: await (await fetch('/sample/requests.txt')).text(), issues: await (await fetch('/sample/issues.txt')).text() };
  // Same checklist as the app: built by the cloud from the requests (one call); the saved copy if that fails.
  let protocol: Protocol = sampleProtocol;
  let source = 'saved checklist (cloud call failed)';
  try {
    protocol = (await buildProtocol(matter)).protocol;
    source = 'checklist built by Google Cloud, as in the app';
  } catch {
    // keep the saved copy
  }
  $('source').textContent = `Using the ${source}: ${protocol.categories.map((c) => c.id).join(', ')}.`;
  const results: ReviewResult[] = [];
  const rows = $('rows');
  let failures = 0, inconsistent = 0, net = 0;
  for (const id of ids) {
    const raw = await (await fetch(`/sample/emails/${id}`)).text();
    const email = await parseEml(raw, id);
    let r: ReviewResult;
    try {
      r = await reviewEmail(email, matter, protocol);
    } catch (e) {
      $('summary').textContent += ` · STOPPED at ${id}: ${String((e as Error)?.message ?? e)}`;
      break;
    }
    results.push(r);
    const failed = !!r.error || /^The model (took too long|gave an|could not fit|returned an error)/.test(r.attorneyReason);
    if (failed) failures++;
    if (/contradicted itself/.test(r.attorneyReason)) inconsistent++;
    if (r.keywordNet) net++;
    const g = labels.find((l) => l.id === id)!;
    const goldTxt = g.privileged ? 'privileged' : g.responsive ? `resp ${g.categories.join(',')}${g.hot ? ' HOT' : ''}` : 'no';
    const nanoTxt = r.privileged ? `privileged (rule)` : `${r.responsive} ${r.categories.join(',')}${r.hot ? ' HOT' : ''}`;
    const right = !failed && (g.privileged ? r.privileged : g.responsive ? r.responsive !== 'no' : r.responsive === 'no');
    const tr = document.createElement('tr');
    tr.innerHTML = `<td>${id}<div class="muted">${email.subject}</div></td><td>${goldTxt}</td><td class="${right ? 'ok' : 'bad'}">${nanoTxt}</td><td>${r.evidenceQuote ? (r.quoteVerified ? 'yes' : 'NO') : '-'}</td><td>${r.engines.join('+')}</td><td>${(r.ms / 1000).toFixed(1)}</td><td class="${failed ? 'bad' : 'muted'}">${r.error ?? (r.attorneyReason || r.reason)}</td>`;
    rows.appendChild(tr);
    const m = evaluate(results, labels);
    $('summary').textContent = `${results.length}/30 done · responsive recall ${fmt(m.responsiveRecall)} · precision ${fmt(m.responsivePrecision)} · hot recall ${fmt(m.hotRecall)} · hot precision ${fmt(m.hotPrecision)} · privileged recall ${fmt(m.privilegedRecall)} · sent to attorney ${fmt(m.attorneyShare)} · ${m.secondsPerEmail?.toFixed(1) ?? '-'} s/email · model failures ${failures} · contradictions ${inconsistent} · keyword net ${net}`;
  }
  runBtn.disabled = false;
});

const fmt = (x: number | null) => (x === null ? '-' : `${Math.round(x * 100)}%`);
refresh();
