import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import './App.css';
import { APP_NAME, TAGLINE } from './brand';
import { TIER } from './firebase-config';
import { buildCanaries, isCanary, mixIn } from './lib/canaries';
import { checkDevice, prepareDevice, type DeviceStatus } from './lib/device';
import { parseEml, parseFiles } from './lib/eml';
import { evaluate } from './lib/evaluate';
import { installLeakGuard, leakEvents, leakStats, onLeakStats, protectText } from './lib/leakGuard';
import { buildProtocol, FALLBACK_LOG_LINE, pickSpotChecks, protocolPayload, reviewEmail, SPOT_CHECK_RATE } from './lib/review';
import { isPlaceholderLine } from './lib/rules';
import { describeError } from './lib/aiErrors';
import { cloudUsage, setUsage } from './lib/cloudBudget';
import { clearSession, dropStaleSessions, loadSession, saveSession, type Session } from './lib/store';
import type { Engine, GoldLabel, Matter, ReviewResult } from './lib/types';
import { sampleMatter, sampleProtocol } from './sampleProtocol';

installLeakGuard();

type Step = 'start' | 'setup' | 'protocol' | 'load' | 'review' | 'results';

const ENGINE_WORDS: Record<Engine, string> = {
  ON_DEVICE: 'Read on this laptop',
  IN_CLOUD: 'Read by Google Cloud',
  RULE: 'Matched by rule, no AI',
  SAVED: 'Saved checklist (cloud call failed)',
};

// Only real client text is protected by the leak guard. The fictional sample may go to the cloud by design.
const protectIfClient = (s: Session, text: string) => { if (!s.matter.isSample) protectText(text); };

const emptyMatter = (): Matter => ({ name: '', counselNames: [], counselDomains: [], hiddenNames: [], requests: '', issues: '', isSample: false });
const newSession = (matter: Matter): Session => ({ matter, protocol: null, protocolEngine: null, emails: [], canaryLabels: [], queue: [], results: {}, overrides: {}, unreadable: [], signedOff: false });
const splitList = (s: string) => s.split(/[,\n]/).map((x) => x.trim()).filter(Boolean);
const pct = (x: number | null) => (x === null ? '–' : `${Math.round(x * 100)}%`);
/** " · about N min left", from this run's own pace (shown after a few emails). */
const eta = (clock: { t0: number; done0: number } | null, done: number, total: number, running: boolean) => {
  if (!running || !clock) return '';
  const n = done - clock.done0;
  if (n < 6) return ' · estimating time left…';
  const left = ((performance.now() - clock.t0) / n) * (total - done) / 1000;
  return left < 60 ? ` · under a minute left` : ` · about ${Math.round(left / 60)} min left`;
};

/** Emails per hour from the run's wall-clock time (falls back to average model time per email). */
const perHour = (s: Session, secondsPerEmail: number | null) => {
  const r = s.runStats;
  if (r && r.emails > 0 && r.ms > 0) return Math.round(r.emails / (r.ms / 3_600_000)).toLocaleString('en');
  return secondsPerEmail ? Math.round(3600 / secondsPerEmail).toLocaleString('en') : '–';
};

export default function App() {
  const [device, setDevice] = useState<DeviceStatus>({ state: 'checking' });
  const [online, setOnline] = useState(navigator.onLine);
  const [leak, setLeak] = useState(leakStats());
  const [step, setStep] = useState<Step>('start');
  const [s, setS] = useState<Session | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<{ title: string; detail: string } | null>(null);
  const [preview, setPreview] = useState(false);
  const [howOpen, setHowOpen] = useState(false);
  const [guardOpen, setGuardOpen] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [runClock, setRunClock] = useState<{ t0: number; done0: number } | null>(null);
  const [running, setRunning] = useState(false);
  const runRef = useRef(false);
  const [gold, setGold] = useState<GoldLabel[]>([]);

  useEffect(() => {
    checkDevice().then(setDevice);
    const on = () => setOnline(true), off = () => setOnline(false);
    window.addEventListener('online', on);
    window.addEventListener('offline', off);
    const unsub = onLeakStats(() => setLeak(leakStats()));
    dropStaleSessions().then(loadSession).then((saved) => {
      setUsage(saved?.cloudUsage);
      if (saved) {
        setS(saved);
        saved.emails.forEach((e) => protectIfClient(saved, e.body));
        setStep(saved.queue.length ? (Object.keys(saved.results).length >= saved.queue.length ? 'results' : 'review') : saved.protocol ? 'load' : 'setup');
      }
    });
    return () => { window.removeEventListener('online', on); window.removeEventListener('offline', off); unsub(); };
  }, []);

  useEffect(() => { if (s) saveSession(s); }, [s]);
  useEffect(() => {
    if (s?.matter.isSample && !gold.length) fetch('/sample/labels.json').then((r) => r.json()).then(setGold).catch(() => {});
  }, [s?.matter.isSample, gold.length]);

  const prepare = async () => {
    setDevice({ state: 'downloading', progress: 0 });
    try {
      await prepareDevice((p) => setDevice({ state: 'downloading', progress: p }));
      setDevice(await checkDevice());
    } catch (e) {
      setDevice({ state: 'unsupported', detail: String(e) });
    }
  };

  // ---------- Start ----------
  const startSample = async () => {
    const [requests, issues] = await Promise.all([fetch('/sample/requests.txt').then((r) => r.text()), fetch('/sample/issues.txt').then((r) => r.text())]);
    setUsage();
    setS(newSession({ ...sampleMatter, requests, issues }));
    setStep('setup');
  };
  const startNew = () => { setUsage(); setS(newSession(emptyMatter())); setStep('setup'); };
  const reset = async () => {
    runRef.current = false; setRunning(false); setConfirmDelete(false);
    await clearSession(); setUsage(); setS(null); setStep('start'); setError(null);
  };

  // ---------- Protocol (cloud) ----------
  const sendProtocol = async () => {
    if (!s) return;
    setPreview(false); setBusy('Building the review checklist in the cloud…'); setError(null);
    try {
      const { protocol, engine } = await buildProtocol(s.matter);
      setS({ ...s, protocol, protocolEngine: engine, cloudUsage: cloudUsage() });
      setStep('protocol');
    } catch (e) {
      const d = describeError(e, 'The cloud could not build the checklist.');
      if (s.matter.isSample) {
        // The sample ships with a checklist built earlier from the same requests, so the demo can go on.
        setS({ ...s, protocol: sampleProtocol, protocolEngine: 'SAVED' });
        setStep('protocol');
        setError({ title: d.title, detail: `${d.detail} Showing the sample's saved checklist instead, built earlier from the same requests.` });
      } else {
        setError(d);
      }
    } finally { setBusy(null); }
  };

  // ---------- Load emails ----------
  const finishLoad = async (emails: Session['emails'], unreadable: string[]) => {
    if (!s?.protocol) return;
    emails.forEach((e) => protectIfClient(s, e.body));
    let queue = emails.map((e) => e.id);
    let canaryLabels: GoldLabel[] = [];
    let all = emails;
    if (!s.matter.isSample) {
      setBusy('Writing practice emails in the cloud from the requests alone (no client text)…');
      try {
        const c = await buildCanaries(s.matter, s.protocol);
        canaryLabels = c.labels;
        all = [...emails, ...c.emails];
        queue = mixIn(queue, c.emails.map((e) => e.id));
      } catch (e) {
        const d = describeError(e, 'The practice emails could not be written.');
        setError({ title: d.title, detail: `${d.detail} This matter will have no accuracy check.` });
      }
    }
    setBusy(null);
    setS({ ...s, emails: all, queue, canaryLabels, unreadable, results: {}, signedOff: false, cloudUsage: cloudUsage() });
    setStep('review');
  };
  const loadSampleEmails = async () => {
    setBusy('Opening the sample mailbox on this laptop…');
    const ids: string[] = await (await fetch('/sample/index.json')).json();
    const emails = await Promise.all(ids.map(async (id) => parseEml(await (await fetch(`/sample/emails/${id}`)).text(), id)));
    setBusy(null);
    finishLoad(emails, []);
  };
  const loadFiles = async (files: FileList | null) => {
    if (!files?.length) return;
    setBusy('Opening the mailbox on this laptop…');
    const { emails, unreadable } = await parseFiles([...files]);
    setBusy(null);
    finishLoad(emails, unreadable);
  };

  // ---------- Review (device) ----------
  const run = useCallback(async () => {
    if (!s?.protocol) return;
    runRef.current = true; setRunning(true); setError(null);
    let cur = s;
    const pending = cur.queue.filter((id) => !cur.results[id]);
    // Nano answers one prompt at a time; the cloud fallback for the sample runs two reviews side by side
    // (still under the per-user quota: call starts are paced in review.ts).
    const workers = cur.matter.isSample && device.state !== 'ready' ? 2 : 1;
    const t0 = performance.now();
    setRunClock({ t0, done0: cur.queue.length - pending.length });
    let finished = 0;
    let stopped = false;
    const worker = async () => {
      while (runRef.current && !stopped) {
        const id = pending.shift();
        if (!id) return;
        const email = cur.emails.find((e) => e.id === id)!;
        let r;
        try {
          r = await reviewEmail(email, cur.matter, cur.protocol!);
        } catch (e) {
          // A problem that would hit every following call: pause; Resume continues with this email.
          stopped = true;
          setError(describeError(e, 'The review stopped.'));
          return;
        }
        if (r.evidenceQuote) protectIfClient(cur, r.evidenceQuote);
        if (r.privilegeLogLine) protectIfClient(cur, r.privilegeLogLine);
        if (!r.error) finished++;
        // New results change what was signed off, so the sign-off has to be given again.
        cur = { ...cur, signedOff: false, results: { ...cur.results, [id]: r }, cloudUsage: cloudUsage() };
        setS(cur);
      }
    };
    await Promise.all(Array.from({ length: workers }, worker));
    const prev = cur.runStats ?? { ms: 0, emails: 0 };
    cur = { ...cur, runStats: { ms: prev.ms + (performance.now() - t0), emails: prev.emails + finished } };
    if (cur.queue.every((id) => cur.results[id])) {
      // Spot-check exactly 10% of the not-responsive pile, now that the pile is complete.
      const picks = pickSpotChecks(cur.queue.filter((id) => !isCanary(id)).map((id) => cur.results[id]));
      if (picks.length) {
        const results = { ...cur.results };
        for (const id of picks) results[id] = { ...results[id], spotCheck: true, needsAttorney: true, attorneyReason: `Random spot-check: ${Math.round(SPOT_CHECK_RATE * 100)}% of the not-responsive pile is checked by a person.` };
        cur = { ...cur, results };
      }
    }
    setS(cur);
    setRunClock(null);
    runRef.current = false; setRunning(false);
    if (cur.queue.every((id) => cur.results[id])) setStep('results');
  }, [s, device.state]);
  const pause = () => { runRef.current = false; };

  const reviewBlocked = !s?.matter.isSample && device.state !== 'ready';
  const done = s ? s.queue.filter((id) => s.results[id]).length : 0;
  const allDone = !!s && s.queue.length > 0 && done === s.queue.length;
  const clientDone = s ? s.queue.filter((id) => s.results[id] && !s.results[id].error && !isCanary(id)).length : 0;
  const clientTotal = s ? s.queue.filter((id) => !isCanary(id)).length : 0;

  return (
    <div className="app">
      <header className="top">
        <div className="brand" onClick={() => setStep(s ? step : 'start')}>
          <span className="mark" aria-hidden>◆</span> {APP_NAME}
          {s?.matter.name && <span className="matter"> · {s.matter.name}</span>}
        </div>
        <div className="chips">
          <DeviceChip device={device} />
          <button className="chip guard" onClick={() => setGuardOpen(true)} title="Open the leak guard log: every outgoing request is checked for 6-word runs of client text before it leaves the browser.">
            {s?.matter.isSample ? <>Sample case: fictional text may go to the cloud</> : <>Client text sent: <b>none</b></>} · {leak.checked} outgoing {leak.checked === 1 ? 'call' : 'calls'} checked{leak.blocked ? ` · ${leak.blocked} blocked` : ''}
          </button>
          <span className={`dot ${online ? 'on' : 'off'}`} title={online ? 'Online' : 'Offline'} />
          <button className="link" onClick={() => setHowOpen(true)}>How it works</button>
        </div>
      </header>

      {!online && <div className="banner">Offline. Review continues on this laptop. Building a checklist needs a connection.</div>}
      {error && (
        <div className="banner error" role="alert">
          <b>{error.title}</b> {error.detail}{' '}
          <button className="link" onClick={() => setError(null)}>Dismiss</button>
        </div>
      )}
      {busy && <div className="banner busy"><span className="spinner" /> {busy}</div>}

      <main>
        {s && step !== 'start' && <StepRail s={s} step={step} go={setStep} />}
        {step === 'start' && (
          <section className="start">
            <div className="hero">
              <div>
                <h1>{TAGLINE}</h1>
                <p className="lead">First-pass review of a client's emails for document requests. The other side's requests go to the cloud once and become a checklist. Every client email is then read by Gemini Nano on this laptop, so client documents never leave it.</p>
              </div>
              <div className="split-visual" aria-label="What each side reads">
                <div className="side cloudside">
                  <span className="where">Google Cloud reads</span>
                  <span className="doc">Requests for production, names hidden</span>
                  <span className="calls">1 call per matter</span>
                </div>
                <div className="arrow" aria-hidden>checklist ↓</div>
                <div className="side localside">
                  <span className="where">This laptop reads</span>
                  <span className="doc">Every client email</span>
                  <span className="calls">Hundreds of calls, free, offline</span>
                </div>
              </div>
            </div>
            <ModelPanel device={device} onPrepare={prepare} />
            <div className="cards">
              <button className="card featured" onClick={startSample}>
                <b>Try the sample case</b>
                <span>A fictional wage-and-hour matter with 200 invented emails and the answer key we wrote for them, so you can see accuracy.</span>
              </button>
              <button className="card" onClick={startNew}>
                <b>New matter</b>
                <span>Your document requests and your client's mailbox export (.eml or .mbox).</span>
              </button>
            </div>
          </section>
        )}

        {step === 'setup' && s && (
          <Setup s={s} setS={setS} online={online} onPreview={() => setPreview(true)} onBack={reset} />
        )}

        {step === 'protocol' && s?.protocol && (
          <section>
            <StepTitle n={2} title="Approve the review checklist" note={<EngineTag e={(s.protocolEngine as Engine) ?? 'IN_CLOUD'} detail="requests only, names hidden" />} />
            <p className="muted">Built by Google Cloud from the document requests. Check each category; edit if needed. Nothing from the client has been read yet.</p>
            <div className="protocol">
              {s.protocol.categories.map((c, i) => (
                <details key={c.id} className="cat">
                  <summary><span className="rq">Request {c.request_no}</span> {c.label}</summary>
                  <p>{c.definition}</p>
                  <label>Key terms<input value={c.key_terms.join(', ')} onChange={(ev) => {
                    const cats = [...s.protocol!.categories]; cats[i] = { ...c, key_terms: splitList(ev.target.value) };
                    setS({ ...s, protocol: { ...s.protocol!, categories: cats } });
                  }} /></label>
                  <p className="muted small">Dates {c.date_from} to {c.date_to}</p>
                </details>
              ))}
              <div className="cat hot"><b>Signs of a hot document</b><ul>{s.protocol.hot_indicators.map((h) => <li key={h}>{h}</li>)}</ul></div>
            </div>
            <div className="actions">
              <button className="ghost" onClick={() => setStep('setup')}>Back</button>
              <button className="primary" onClick={() => setStep('load')}>Approve checklist</button>
            </div>
          </section>
        )}

        {step === 'load' && s && (
          <section>
            <StepTitle n={3} title="Open the client's mailbox on this laptop" />
            <p className="muted">Files are opened and split into messages in this browser. Nothing is uploaded.</p>
            {s.matter.isSample ? (
              <button className="primary big" onClick={loadSampleEmails}>Use the 200 sample emails</button>
            ) : (
              <label className="drop">
                <input type="file" multiple accept=".eml,.mbox" onChange={(e) => loadFiles(e.target.files)} />
                <b>Choose .eml files or an .mbox export</b>
                <span>Attachments are not read in this version; they are flagged for a person.</span>
              </label>
            )}
            {!s.matter.isSample && <p className="muted small">The cloud will also write about 24 fictional practice emails from the requests alone. They are mixed into the review unseen, never exported, and tell you how accurate the review was on this matter.</p>}
          </section>
        )}

        {step === 'review' && s && (
          <section>
            <StepTitle n={4} title={s.matter.isSample ? 'Review the sample' : 'Private review'} note={<SentCounter s={s} reviewed={clientDone} />} />
            {reviewBlocked && (
              <div className="callout">
                {device.state === 'downloading' ? `Waiting for the on-device model (${Math.round(device.progress * 100)}%). Client emails are only ever read on this laptop, so review starts when it is ready.` :
                 device.state === 'unsupported' ? 'This laptop cannot run private review (needs desktop Chrome with on-device AI). Client emails are never sent to the cloud instead. Try the sample case to see the flow.' :
                 <>Private review needs the on-device model. <button className="primary" onClick={prepare}>Prepare on-device model</button></>}
              </div>
            )}
            {s.matter.isSample && device.state !== 'ready' && <div className="callout info"><span>This laptop can't run Gemini Nano, so this <b>fictional</b> sample is read by Google Cloud instead, two emails at a time: <b>about 2 minutes</b> for 200 emails. Real client files never fall back to the cloud.</span></div>}
            {/* Practice emails are mixed in unseen, so progress counts the matter's own emails. */}
            <Progress done={clientDone} total={clientTotal} label={`${clientDone} / ${clientTotal}${eta(runClock, done, s.queue.length, running)}`} />
            <div className="actions">
              {allDone ? (
                <button className="primary" onClick={() => setStep('results')}>See results</button>
              ) : !running ? (
                <button className="primary" disabled={reviewBlocked} onClick={run}>{done ? 'Resume review' : s.matter.isSample ? 'Start review' : 'Start private review'}</button>
              ) : (
                <button className="ghost" onClick={pause}>Pause</button>
              )}
              {done > 0 && !allDone && <button className="ghost" onClick={() => setStep('results')}>See results so far</button>}
            </div>
            <Feed s={s} />
          </section>
        )}

        {step === 'results' && s && (
          <Results s={s} setS={setS} gold={s.matter.isSample ? gold : s.canaryLabels} onReview={() => setStep('review')} onReset={() => setConfirmDelete(true)} />
        )}
      </main>

      {preview && s && (
        <Modal onClose={() => setPreview(false)} title="What the cloud will see">
          <p className="muted small">This exact text goes to Google Cloud to build the checklist. No client documents are included. Names you listed are replaced with placeholders.</p>
          <pre className="payload">{protocolPayload(s.matter).masked}</pre>
          <p className={`tier ${TIER}`}>{TIER === 'paid'
            ? 'Paid tier: Google does not use this text to improve its products.'
            : 'Free tier: Google may use this text to improve its products, and people may review it. For real matters, use the paid tier or keep names hidden.'}</p>
          <p className="muted small">The requests still relate to the representation; the attorney decides whether sending them is appropriate.</p>
          <div className="actions">
            <button className="ghost" onClick={() => setPreview(false)}>Edit</button>
            <button className="primary" disabled={!online} onClick={sendProtocol}>Send to Google Cloud</button>
          </div>
        </Modal>
      )}
      {howOpen && <HowItWorks onClose={() => setHowOpen(false)} />}
      {guardOpen && <GuardLog onClose={() => setGuardOpen(false)} isSample={!!s?.matter.isSample} />}
      {confirmDelete && s && (
        <Modal title="Delete this matter?" onClose={() => setConfirmDelete(false)}>
          <p>This permanently deletes <b>{s.matter.name || 'this matter'}</b> from this browser: the {s.emails.length} emails, every result, your changes and the sign-off. It can't be undone.</p>
          <p className="muted small">Files you already exported are not affected.</p>
          <div className="actions">
            <button className="ghost" autoFocus onClick={() => setConfirmDelete(false)}>Cancel</button>
            <button className="primary danger" onClick={reset}>Delete</button>
          </div>
        </Modal>
      )}
    </div>
  );
}

// ---------- Components ----------

function DeviceChip({ device }: { device: DeviceStatus }) {
  const t = device.state === 'ready' ? 'On-device model ready' : device.state === 'downloading' ? `On-device model downloading ${Math.round(device.progress * 100)}%` : device.state === 'downloadable' ? 'On-device model not downloaded' : device.state === 'unsupported' ? 'No on-device model on this laptop' : 'Checking on-device model…';
  return <span className={`chip device ${device.state}`}>{t}</span>;
}

function ModelPanel({ device, onPrepare }: { device: DeviceStatus; onPrepare: () => void }) {
  if (device.state === 'ready') return <p className="muted small">Gemini Nano is ready on this laptop.</p>;
  if (device.state === 'downloading') return <Progress done={Math.round(device.progress * 100)} total={100} label="Downloading the on-device model (one time, a few minutes). You can set up a matter meanwhile." />;
  if (device.state === 'downloadable') return <div className="callout soft">Private review uses Gemini Nano, built into Chrome. <button className="primary" onClick={onPrepare}>Prepare on-device model</button> <span className="small muted">One-time download; you can set up a matter meanwhile.</span></div>;
  if (device.state === 'unsupported') return (
    <div className="callout info">
      <span><b>This laptop can't run Gemini Nano,</b> so the fictional sample runs in Google Cloud instead (about 2 minutes for 200 emails), and every result says which engine read it. Real client files never go to the cloud: they wait for the on-device model. <span className="small muted">{device.detail}</span></span>
    </div>
  );
  return null;
}

const STEPS: { key: Step; label: string }[] = [
  { key: 'setup', label: 'Matter and requests' },
  { key: 'protocol', label: 'Checklist' },
  { key: 'load', label: 'Mailbox' },
  { key: 'review', label: 'Review' },
  { key: 'results', label: 'Results' },
];

/** Where you are in the five steps; finished steps stay visible and open on click. */
function StepRail({ s, step, go }: { s: Session; step: Step; go: (st: Step) => void }) {
  const doneUpTo = s.queue.length && s.queue.every((id) => s.results[id]) ? 4 : s.queue.length ? 3 : s.protocol ? 1 : -1;
  const idx = STEPS.findIndex((x) => x.key === step);
  return (
    <nav className="rail" aria-label="Steps">
      {STEPS.map((x, i) => {
        const done = i <= doneUpTo && i !== idx;
        // The mailbox step can't be reopened once emails are loaded (it would start a new review).
        const reachable = i !== idx && (i <= doneUpTo + 1) && !(x.key === 'load' && s.emails.length) && !(x.key === 'setup' && s.protocol && s.emails.length);
        const note = x.key === 'protocol' && s.protocolEngine ? (s.protocolEngine === 'IN_CLOUD' ? 'by Google Cloud' : s.protocolEngine === 'SAVED' ? 'saved copy' : '') : '';
        return (
          <button key={x.key} className={`railstep ${i === idx ? 'now' : done ? 'done' : ''}`} disabled={!reachable} aria-current={i === idx ? 'step' : undefined} onClick={() => go(x.key)}>
            <span className="n">{done ? '✓' : i + 1}</span>
            <span>{x.label}{note && <span className="muted"> · {note}</span>}</span>
          </button>
        );
      })}
    </nav>
  );
}

function GuardLog({ onClose, isSample }: { onClose: () => void; isSample: boolean }) {
  const st = leakStats();
  const ev = leakEvents();
  return (
    <Modal title="Leak guard log" onClose={onClose}>
      <p className="muted small">
        Every request this tab sends is checked before it leaves the browser. A request is blocked if its body contains a run of 6 words from a client email, an evidence quote or a privilege-log line.
        {isSample && ' The fictional sample is not client text, so its emails are not protected and may be read by Google Cloud.'}
      </p>
      <p><b>{st.checked}</b> checked · <b>{st.blocked}</b> blocked</p>
      {ev.length === 0 ? <p className="muted">No requests yet.</p> : (
        <table className="guardlog">
          <thead><tr><th>Time</th><th>To</th><th>Result</th></tr></thead>
          <tbody>
            {ev.slice(0, 100).map((e, i) => (
              <tr key={i} className={e.blocked ? 'bad' : ''}>
                <td>{new Date(e.t).toLocaleTimeString('en-GB')}</td>
                <td><code>{e.host}{e.path}</code></td>
                <td>{e.blocked ? `Blocked: ${e.why}` : e.why ? `Passed: ${e.why}` : 'Passed'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <p className="muted small">Showing the latest {Math.min(ev.length, 100)} of {st.checked} requests. Only the address is listed, never the request's content. The log covers this browser tab.</p>
      <div className="actions"><button className="primary" onClick={onClose}>Close</button></div>
    </Modal>
  );
}

function StepTitle({ n, title, note }: { n: number; title: string; note?: React.ReactNode }) {
  return <div className="steptitle"><span className="n">{n}</span><h2>{title}</h2>{note && <div className="note">{note}</div>}</div>;
}

function EngineTag({ e, detail, words }: { e: Engine; detail?: string; words?: string }) {
  return <span className={`engine ${e}`} title={e === 'RULE' || e === 'SAVED' ? 'Decided without AI' : `inferenceSource: ${e}`}>{words ?? ENGINE_WORDS[e]}{detail ? ` · ${detail}` : ''}<code>{e}</code></span>;
}

/** The engines behind one result, in words that say what each did. */
function EngineTags({ r }: { r: ReviewResult }) {
  return (
    <>
      {r.engines.map((en) => (
        <EngineTag key={en} e={en} words={en === 'RULE' ? (r.privileged ? 'Privileged by rule (counsel list)' : 'Decided by rule, no AI') : undefined} />
      ))}
    </>
  );
}

function Progress({ done, total, label }: { done: number; total: number; label?: string }) {
  const p = total ? done / total : 0;
  return <div className="progress"><div className="bar"><div style={{ width: `${p * 100}%` }} /></div><span className="small muted">{label ?? `${done} / ${total}`}</span></div>;
}

function Setup({ s, setS, online, onPreview, onBack }: { s: Session; setS: (s: Session) => void; online: boolean; onPreview: () => void; onBack: () => void }) {
  const m = s.matter;
  const upd = (patch: Partial<Matter>) => setS({ ...s, matter: { ...m, ...patch } });
  return (
    <section>
      <StepTitle n={1} title={m.isSample ? 'The sample matter (fictional)' : 'Set up the matter'} />
      <div className="grid">
        <div className="col">
          <h3>Stays on this laptop</h3>
          <label>Matter name<input value={m.name} onChange={(e) => upd({ name: e.target.value })} placeholder="e.g. Client v. Employer" /></label>
          <label>Our counsel (names)<input value={m.counselNames.join(', ')} onChange={(e) => upd({ counselNames: splitList(e.target.value) })} placeholder="Priya Shah, Tom Okafor" /></label>
          <label>Our counsel (email domains)<input value={m.counselDomains.join(', ')} onChange={(e) => upd({ counselDomains: splitList(e.target.value) })} placeholder="ourfirm.example" /></label>
          <p className="muted small">Any email to or from these people is marked privileged by a fixed rule.</p>
          <label>Names to hide from the cloud<input value={m.hiddenNames.join(', ')} onChange={(e) => upd({ hiddenNames: splitList(e.target.value) })} placeholder="client, employer, managers" /></label>
        </div>
        <div className="col">
          <h3>Goes to the cloud once (names hidden)</h3>
          <label>The other side's document requests<textarea rows={9} value={m.requests} onChange={(e) => upd({ requests: e.target.value })} /></label>
          <label>Case issues in 3–5 lines<textarea rows={4} value={m.issues} onChange={(e) => upd({ issues: e.target.value })} /></label>
        </div>
      </div>
      <div className="actions">
        <button className="ghost" onClick={onBack}>Back</button>
        <button className="primary" disabled={!m.requests.trim() || !online} onClick={onPreview}>{online ? 'Review what will be sent' : 'Needs a connection'}</button>
      </div>
    </section>
  );
}

function Feed({ s }: { s: Session }) {
  const recent = s.queue.filter((id) => s.results[id] && !isCanary(id)).slice(-12).reverse();
  return (
    <ul className="feed">
      {recent.map((id) => {
        const r = s.results[id], e = s.emails.find((x) => x.id === id)!;
        return (
          <li key={id} className={r.hot ? 'hot' : ''}>
            <div className="row1"><Verdict r={r} /><span className="subj">{e.subject}</span><span className="muted small">{e.date.slice(0, 10)}</span></div>
            {r.evidenceQuote && r.quoteVerified && <blockquote>“{r.evidenceQuote}”</blockquote>}
            {r.error && <p className="small reason">{r.attorneyReason}</p>}
            <div className="row2"><EngineTags r={r} /><span className="muted small">{r.error ? 'not read' : r.engines.every((en) => en === 'RULE') ? 'rule' : `${(r.ms / 1000).toFixed(1)} s`}</span></div>
          </li>
        );
      })}
    </ul>
  );
}

function Verdict({ r }: { r: ReviewResult }) {
  if (r.error && !r.privileged) return <span className="pill unsure">Not read</span>;
  if (r.privileged) return <span className={`pill priv`}>{r.atRisk ? 'Privilege at risk' : 'Privileged'}</span>;
  if (r.needsAttorney) return <span className="pill unsure">Needs attorney</span>;
  if (r.hot) return <span className="pill hot">Hot</span>;
  if (r.responsive === 'yes') return <span className="pill yes">Responsive {r.categories.join(', ')}</span>;
  return <span className="pill no">Not responsive</span>;
}

type Tab = 'hot' | 'responsive' | 'privileged' | 'attorney' | 'no' | 'failed';

/** One honest count everywhere: reviewed = AI-read + rule-only; failures shown apart. */
function engineCounts(s: Session) {
  const rs = Object.entries(s.results).filter(([id]) => !isCanary(id)).map(([, r]) => r);
  const ok = rs.filter((r) => !r.error);
  return {
    reviewed: ok.length,
    failed: rs.length - ok.length,
    cloud: ok.filter((r) => r.engines.includes('IN_CLOUD')).length,
    device: ok.filter((r) => r.engines.includes('ON_DEVICE')).length,
    rule: ok.filter((r) => r.engines.every((e) => e === 'RULE')).length,
  };
}

function SentCounter({ s }: { s: Session; reviewed?: number }) {
  const c = engineCounts(s);
  const parts = [c.cloud && `${c.cloud} by Google Cloud`, c.device && `${c.device} on this laptop`, c.rule && `${c.rule} by rule`].filter(Boolean).join(', ');
  return (
    <span className="counter">
      {c.reviewed} reviewed{parts ? `: ${parts}` : ''}{c.failed ? <> · <span className="bad">{c.failed} not read</span></> : null}
      {s.matter.isSample ? ' (fictional sample)' : <> · <b>0 client documents sent</b></>}
    </span>
  );
}

function CloudUseLine({ s }: { s: Session }) {
  const u = s.cloudUsage ?? cloudUsage();
  if (!u.calls) return null;
  return <p className="muted small">Cloud use for this matter: {u.calls} calls, {u.input.toLocaleString('en')} input and {u.output.toLocaleString('en')} output tokens.</p>;
}

function Results({ s, setS, gold, onReview, onReset }: { s: Session; setS: (s: Session) => void; gold: GoldLabel[]; onReview: () => void; onReset: () => void }) {
  const [tab, setTabRaw] = useState<Tab>('hot');
  const [open, setOpen] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const setTab = (t: Tab) => { setTabRaw(t); setOpen(null); };
  const res = useMemo(() => s.queue.filter((id) => s.results[id] && !isCanary(id)).map((id) => ({ ...s.results[id], ...s.overrides[id] })), [s]);
  // Every email sits in exactly one tab, so the counts add up to the number of emails.
  const failedRes = res.filter((r) => r.error && !r.privileged);
  const readRes = res.filter((r) => !(r.error && !r.privileged));
  const groups: Record<Tab, ReviewResult[]> = {
    attorney: readRes.filter((r) => r.needsAttorney),
    privileged: readRes.filter((r) => r.privileged && !r.needsAttorney),
    hot: readRes.filter((r) => r.hot && !r.privileged && !r.needsAttorney),
    responsive: readRes.filter((r) => r.responsive === 'yes' && !r.hot && !r.privileged && !r.needsAttorney),
    no: readRes.filter((r) => r.responsive !== 'yes' && !r.privileged && !r.needsAttorney),
    failed: failedRes,
  };
  // The privilege log holds counsel emails; forwarded ones wait for the attorney's decision.
  const privilegeLog = res.filter((r) => r.privileged && !r.atRisk);
  const responsiveList = res.filter((r) => r.responsive === 'yes' && !r.privileged && !r.error);
  const evalSet = s.matter.isSample ? gold : gold;
  const evalResults = s.queue.filter((id) => s.results[id] && (s.matter.isSample ? !isCanary(id) : isCanary(id))).map((id) => s.results[id]);
  const m = evalSet.length ? evaluate(evalResults, evalSet) : null;
  const mUsable = m && m.n > 0;
  const email = open ? s.emails.find((e) => e.id === open) : null;
  const r = open ? res.find((x) => x.id === open) : null;

  const exportCsv = (name: string, rows: string[][]) => {
    const csv = rows.map((row) => row.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(',')).join('\n');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
    a.download = name;
    a.click();
    setNotice(`Downloaded ${name}: ${rows.length - 1} ${rows.length - 1 === 1 ? 'row' : 'rows'}.`);
  };
  const emailOf = (id: string) => s.emails.find((e) => e.id === id)!;

  return (
    <section>
      <StepTitle n={5} title="Results" note={<SentCounter s={s} reviewed={res.length} />} />
      {m && m.failed > 0 && (
        <div className="callout error-soft">
          <b>{m.failed} of {m.failed + m.n} emails could not be read.</b> They are in the "Not read" tab and are left out of every number below. Fix the cause shown on each, then go back to the review and press Resume.
        </div>
      )}
      {mUsable && (
        <div className="metrics">
          <div><b>{pct(m.responsiveRecall)}</b><span>responsive caught</span></div>
          <div><b>{pct(m.responsivePrecision)}</b><span>precision</span></div>
          <div><b>{pct(m.hotRecall)}</b><span>hot caught</span></div>
          <div><b>{pct(m.hotPrecision)}</b><span>hot precision</span></div>
          {s.matter.isSample && <div><b>{pct(m.privilegedRecall)}</b><span>privileged caught</span></div>}
          <div><b>{pct(m.attorneyShare)}</b><span>sent to the attorney</span></div>
          <div><b>{perHour(s, m.secondsPerEmail)}</b><span>emails per hour (manual: 50–60)</span></div>
          <p className="muted small">{s.matter.isSample ? `Measured on all ${m.n} sample emails reviewed, against the answer key we wrote for this fictional set.` : `Measured on ${m.n} practice emails the cloud wrote from the requests alone and mixed into this run.`} "Caught" counts emails marked responsive or sent to the attorney queue, so read it together with the share sent to the attorney. Emails per hour is measured on the clock over the whole run.</p>
        </div>
      )}
      {m && !mUsable && <p className="callout soft">No emails were read, so there is no accuracy to show.</p>}
      <CloudUseLine s={s} />
      <div className="tabs">
        {([['hot', 'Hot'], ['responsive', 'Responsive'], ['privileged', 'Privileged'], ['attorney', 'Needs attorney'], ['no', 'Not responsive'], ...(groups.failed.length ? [['failed', 'Not read']] : [])] as [Tab, string][]).map(([k, label]) => (
          <button key={k} className={tab === k ? 'on' : ''} onClick={() => setTab(k)}>{label} <span className="count">{groups[k].length}</span></button>
        ))}
      </div>
      <div className="split">
        <ul className="list">
          {groups[tab].length === 0 && <li className="muted">Nothing here.</li>}
          {groups[tab].map((x) => {
            const e = emailOf(x.id);
            return <li key={x.id} className={open === x.id ? 'sel' : ''} onClick={() => setOpen(x.id)}><Verdict r={x} /><span className="subj">{e.subject}</span><span className="muted small">{e.from.replace(/<.*>/, '')} · {e.date.slice(0, 10)}</span>{x.attorneyReason && <span className="small reason">{x.attorneyReason}</span>}</li>;
          })}
        </ul>
        <div className="reader">
          {email && r ? (
            <>
              <h3>{email.subject}</h3>
              <p className="muted small">{email.from} → {email.to.join(', ')} · {email.date.slice(0, 16).replace('T', ' ')}</p>
              <div className="row2"><EngineTags r={r} /></div>
              {r.attorneyReason && <p className="callout soft small"><b>Why it's here:</b> {r.attorneyReason}</p>}
              {r.privileged && r.atRisk && (
                <div className="callout soft small"><span>This counsel email was forwarded outside the client–lawyer relationship, so it is <b>not on the privilege log</b> until an attorney decides.{' '}
                  <button className="link" onClick={() => { setS({ ...s, overrides: { ...s.overrides, [r.id]: { atRisk: false, needsAttorney: false, attorneyReason: 'Attorney kept it on the privilege log.' } } }); setOpen(null); }}>Keep it on the privilege log</button>
                </span></div>
              )}
              {r.privilegeLogLine && <p className="logline"><b>Privilege log:</b> {r.privilegeLogLine}{isPlaceholderLine(r.privilegeLogLine) && <span className="muted small"> (placeholder)</span>}</p>}
              {r.reason && <p className="small"><b>Model's reason:</b> {r.reason}</p>}
              <div className="body">{highlight(email.body, r.quoteVerified ? r.evidenceQuote : '')}</div>
              {email.attachments.length > 0 && <p className="callout soft small">Attachment not read: {email.attachments.join(', ')}. A person should review it.</p>}
              <div className="actions">
                <button className="ghost" onClick={() => { setS({ ...s, overrides: { ...s.overrides, [r.id]: { responsive: 'yes', needsAttorney: false } } }); setOpen(null); }}>Mark responsive</button>
                <button className="ghost" onClick={() => { setS({ ...s, overrides: { ...s.overrides, [r.id]: { responsive: 'no', hot: false, needsAttorney: false } } }); setOpen(null); }}>Mark not responsive</button>
              </div>
            </>
          ) : <p className="muted">Select an email to see why it was tagged.</p>}
        </div>
      </div>
      <div className="export">
        <label><input type="checkbox" checked={s.signedOff} onChange={(e) => setS({ ...s, signedOff: e.target.checked })} /> I am the attorney (or supervised by one) and I reviewed these tags.</label>
        <div className="actions">
          <button className="ghost" onClick={onReview}>Back to review</button>
          <button className="ghost" onClick={onReset}>Delete this matter from the browser</button>
          <button className="primary" disabled={!s.signedOff} onClick={() => exportCsv('privilege-log.csv', [['Date', 'From', 'To', 'Description'], ...privilegeLog.map((x) => { const e = emailOf(x.id); return [e.date.slice(0, 10), e.from, e.to.join('; '), x.privilegeLogLine || FALLBACK_LOG_LINE]; })])}>Export privilege log ({privilegeLog.length})</button>
          <button className="primary" disabled={!s.signedOff} onClick={() => exportCsv('responsive-list.csv', [['File', 'Date', 'Subject', 'Requests', 'Hot'], ...responsiveList.map((x) => { const e = emailOf(x.id); return [x.id, e.date.slice(0, 10), e.subject, x.categories.join(' '), x.hot ? 'yes' : '']; })])}>Export responsive list ({responsiveList.length})</button>
        </div>
        {notice && <p className="small ok" role="status">{notice}</p>}
      </div>
    </section>
  );
}

function highlight(body: string, quote: string) {
  if (!quote) return body;
  const i = body.toLowerCase().indexOf(quote.toLowerCase());
  if (i < 0) return body;
  return <>{body.slice(0, i)}<mark>{body.slice(i, i + quote.length)}</mark>{body.slice(i + quote.length)}</>;
}

function Modal({ title, children, onClose }: { title: string; children: React.ReactNode; onClose: () => void }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  return <div className="overlay" onClick={onClose}><div className="modal" onClick={(e) => e.stopPropagation()}><h2>{title}</h2>{children}</div></div>;
}

function HowItWorks({ onClose }: { onClose: () => void }) {
  return (
    <Modal title="How it works" onClose={onClose}>
      <ol className="how">
        <li><b>The cloud reads the requests.</b> The other side's document requests, with names hidden, go once to Gemini in the cloud (Firebase AI Logic, <code>ONLY_IN_CLOUD</code>). It returns a checklist.</li>
        <li><b>Your laptop reads the client.</b> Each client email is read by Gemini Nano in Chrome (<code>ONLY_ON_DEVICE</code>). That mode never falls back to the cloud: before the model is ready it waits or fails, while <code>PREFER_ON_DEVICE</code> would quietly use the cloud.</li>
        <li><b>Rules where rules are better.</b> Privilege comes from your counsel list, not a guess. An answer whose quote is not found word for word in the email goes to the attorney queue. When a run finishes, a random 10% of the not-responsive pile (rounded up) goes to the attorney queue as a spot-check.</li>
        <li><b>Accuracy on every matter.</b> The cloud writes fictional practice emails from the requests alone; they are mixed in unseen, never exported, and measure how well this run did.</li>
        <li><b>A guard on the way out.</b> Every outgoing request (fetch, XMLHttpRequest, beacons) is checked for 6-word runs of client text, quotes or log lines, and blocked if it contains any. Click the badge in the header to see the log.</li>
        <li><b>Your call.</b> Results are drafts. Exports need an attorney's sign-off. Everything is stored only in this browser; "Delete this matter" wipes it.</li>
      </ol>
      <p className="muted small">The fictional sample uses <code>PREFER_ON_DEVICE</code>, so on a machine without Nano it is read by Google Cloud. Every result is labelled with what decided it: "Read by Google Cloud", "Read on this laptop", or "Decided by rule, no AI". Its emails are not client text, so the guard lets them through. Real client files never go to the cloud.</p>
      <p className="muted small">Build {__BUILD__}.</p>
      <div className="actions"><button className="primary" onClick={onClose}>Close</button></div>
    </Modal>
  );
}
