import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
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
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [dark, toggleTheme] = useTheme();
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
  // A new step starts at the top, with focus on its heading (keyboard and screen-reader users land on the new content).
  const firstStep = useRef(true);
  useEffect(() => {
    document.title = step === 'start' ? `${APP_NAME}: private first-pass review` : `${STEP_TITLES[step]} – ${APP_NAME}`;
    if (firstStep.current) { firstStep.current = false; return; }
    window.scrollTo({ top: 0 });
    requestAnimationFrame(() => (document.querySelector('main h1, main h2') as HTMLElement | null)?.focus({ preventScroll: true }));
  }, [step]);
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

  // Sample matters on a laptop without Nano are read by Google Cloud; everything else is read here.
  const reviewInCloud = !!s?.matter.isSample && device.state !== 'ready';
  const hasTyped = !!s && !s.matter.isSample && !!(s.matter.name || s.matter.requests || s.matter.issues || s.matter.counselNames.length || s.matter.counselDomains.length || s.matter.hiddenNames.length);

  return (
    <div className="app">
      <a className="skip" href="#main">Skip to content</a>
      <header className="top">
        <div className="brand">
          <SealMark />
          <span className="name">{APP_NAME}</span>
          {s?.matter.name && <span className="matter">{s.matter.name}</span>}
        </div>
        <div className="status" aria-label="Status">
          <DeviceChip device={device} />
          <button className="chip guard" onClick={() => setGuardOpen(true)} title="Open the leak guard log: every outgoing request is checked for 6-word runs of client text before it leaves the browser.">
            <CloudIcon />
            <span>{s?.matter.isSample ? <>Sample case: fictional text may go to the cloud</> : <>Client text sent: <b>none</b></>} · {leak.checked} outgoing {leak.checked === 1 ? 'call' : 'calls'} checked{leak.blocked ? ` · ${leak.blocked} blocked` : ''}</span>
          </button>
          <span className={`net ${online ? 'on' : 'off'}`} title={online ? 'Online' : 'Offline'}><span className="dot" aria-hidden /><span className={online ? 'sr-only' : ''}>{online ? 'Online' : 'Offline'}</span></span>
          <button className="iconbtn" aria-label="Dark theme" aria-pressed={dark} title={dark ? 'Switch to the light theme' : 'Switch to the dark theme'} onClick={toggleTheme}>{dark ? <SunIcon /> : <MoonIcon />}</button>
          <button className="link" onClick={() => setHowOpen(true)}>How it works</button>
        </div>
      </header>

      {!online && <div className="banner" role="status">Offline. Review continues on this laptop. Building a checklist needs a connection.</div>}
      {error && (
        <div className="banner error" role="alert">
          <span><b>{error.title}</b> {error.detail}</span>
          <button className="link" onClick={() => setError(null)}>Dismiss</button>
        </div>
      )}
      {busy && <div className="banner busy" role="status"><span className="spinner" aria-hidden /> {busy}</div>}

      <main id="main">
        {s && step !== 'start' && <StepRail s={s} step={step} go={setStep} reviewInCloud={reviewInCloud} />}
        {step === 'start' && (
          <div className="start">
            <div className="hero">
              <div className="hero-text">
                <h1>{TAGLINE}</h1>
                <p className="lead">First-pass review of a client's emails for document requests. The other side's requests go to the cloud once and become a checklist. Every client email is then read by Gemini Nano on this laptop, so client documents never leave it.</p>
              </div>
              <figure className="boundary" aria-label="What each side reads">
                <div className="zone cloudzone">
                  <span className="where"><CloudIcon /> Google Cloud reads</span>
                  <span className="doc">Requests for production, names hidden</span>
                  <span className="calls">1 call per matter</span>
                </div>
                <div className="handoff" aria-hidden><span>checklist</span></div>
                <div className="zone sealzone">
                  <span className="where"><LaptopIcon /> This laptop reads</span>
                  <span className="doc">Every client email</span>
                  <span className="calls">Hundreds of calls, free, offline</span>
                </div>
                <figcaption>Client emails stay inside the sealed line.</figcaption>
              </figure>
            </div>
            <ModelPanel device={device} onPrepare={prepare} />
            <div className="choices">
              <button className="choice featured" onClick={startSample}>
                <span className="choice-title">Try the sample case</span>
                <span className="choice-body">A fictional wage-and-hour matter with 200 invented emails and the answer key we wrote for them, so you can see accuracy.</span>
                <span className="choice-go">Open the sample</span>
              </button>
              <button className="choice" onClick={startNew}>
                <span className="choice-title">New matter</span>
                <span className="choice-body">Your document requests and your client's mailbox export (.eml or .mbox).</span>
                <span className="choice-go">Set up a matter</span>
              </button>
            </div>
          </div>
        )}

        {step === 'setup' && s && (
          <Setup s={s} setS={setS} online={online} onPreview={() => setPreview(true)} onBack={() => (hasTyped ? setConfirmDiscard(true) : reset())} />
        )}

        {step === 'protocol' && s?.protocol && (
          <section className="sheet">
            <StepTitle n={2} title="Approve the review checklist" note={<EngineTag e={(s.protocolEngine as Engine) ?? 'IN_CLOUD'} detail="requests only, names hidden" />} />
            <p className="intro">Built by Google Cloud from the document requests. Check each category; edit if needed. Nothing from the client has been read yet.</p>
            {s.protocol.global_date_from && <p className="daterange">Date range for every request: <b>{s.protocol.global_date_from} to {s.protocol.global_date_to}</b></p>}
            <div className="protocol">
              {s.protocol.categories.map((c, i) => (
                <details key={c.id} className="cat">
                  <summary><span className="rq">Request {c.request_no}</span><span className="cat-label">{c.label}</span>{(c.date_from !== s.protocol!.global_date_from || c.date_to !== s.protocol!.global_date_to) && <span className="cat-dates">{c.date_from} to {c.date_to}</span>}</summary>
                  <div className="cat-body">
                    <p>{c.definition}</p>
                    <ListField label="Key terms" hint="Separate terms with commas." value={c.key_terms} onChange={(key_terms) => {
                      const cats = [...s.protocol!.categories]; cats[i] = { ...c, key_terms };
                      setS({ ...s, protocol: { ...s.protocol!, categories: cats } });
                    }} />
                  </div>
                </details>
              ))}
              <div className="cat hot"><h3>Signs of a hot document</h3><ul>{s.protocol.hot_indicators.map((h) => <li key={h}>{h}</li>)}</ul></div>
            </div>
            <div className="actions">
              <button className="ghost" onClick={() => setStep('setup')}>Back</button>
              <button className="primary" onClick={() => setStep('load')}>Approve checklist</button>
            </div>
          </section>
        )}

        {step === 'load' && s && (
          <section className="sheet">
            <StepTitle n={3} title="Open the client's mailbox on this laptop" />
            <p className="intro">Files are opened and split into messages in this browser. Nothing is uploaded.</p>
            {s.matter.isSample ? (
              <div className="drop sample">
                <LaptopIcon />
                <b>The sample mailbox: 200 fictional emails</b>
                <span>Work, family, shopping and newsletters, with counsel threads mixed in, as a client's export would be.</span>
                <button className="primary big" onClick={loadSampleEmails}>Use the 200 sample emails</button>
              </div>
            ) : (
              <label className="drop">
                <input type="file" multiple accept=".eml,.mbox" onChange={(e) => loadFiles(e.target.files)} />
                <LaptopIcon />
                <b>Choose .eml files or an .mbox export</b>
                <span>Attachments are not read in this version; they are flagged for a person.</span>
              </label>
            )}
            {!s.matter.isSample && <p className="muted small">The cloud will also write about 24 fictional practice emails from the requests alone. They are mixed into the review unseen, never exported, and tell you how accurate the review was on this matter.</p>}
          </section>
        )}

        {step === 'review' && s && (
          <section className="sheet">
            <StepTitle n={4} title={s.matter.isSample ? 'Review the sample' : 'Private review'} note={<SentCounter s={s} reviewed={clientDone} />} />
            {reviewBlocked && (
              <div className="callout">
                {device.state === 'downloading' ? `Waiting for the on-device model (${Math.round(device.progress * 100)}%). Client emails are only ever read on this laptop, so review starts when it is ready.` :
                 device.state === 'unsupported' ? 'This laptop cannot run private review (needs desktop Chrome with on-device AI). Client emails are never sent to the cloud instead. Try the sample case to see the flow.' :
                 <><span>Private review needs the on-device model.</span> <button className="primary" onClick={prepare}>Prepare on-device model</button></>}
              </div>
            )}
            {reviewInCloud && <div className="callout info"><CloudIcon /><span>This laptop can't run Gemini Nano, so this <b>fictional</b> sample is read by Google Cloud instead, two emails at a time: <b>about 2 minutes</b> for 200 emails. Real client files never fall back to the cloud.</span></div>}
            {/* Practice emails are mixed in unseen, so progress counts the matter's own emails. */}
            <div className={`runbar ${reviewInCloud ? 'cloud' : 'local'}`}>
              <Progress done={clientDone} total={clientTotal} label={`${clientDone} / ${clientTotal}${eta(runClock, done, s.queue.length, running)}`} name="Review progress" />
              <div className="actions inline">
                {done > 0 && !allDone && <button className="ghost" onClick={() => setStep('results')}>See results so far</button>}
                {allDone ? (
                  <button className="primary" onClick={() => setStep('results')}>See results</button>
                ) : !running ? (
                  <button className="primary" disabled={reviewBlocked} onClick={run}>{done ? 'Resume review' : s.matter.isSample ? 'Start review' : 'Start private review'}</button>
                ) : (
                  <button className="ghost" onClick={pause}>Pause</button>
                )}
              </div>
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
          <div className="envelope">
            <span className="envelope-label"><CloudIcon /> Leaves this laptop</span>
            <pre className="payload" tabIndex={0} aria-label="Text that will be sent">{protocolPayload(s.matter).masked}</pre>
          </div>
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
            <button className="ghost" data-autofocus onClick={() => setConfirmDelete(false)}>Cancel</button>
            <button className="primary danger" onClick={reset}>Delete</button>
          </div>
        </Modal>
      )}
      {confirmDiscard && (
        <Modal title="Discard this matter?" onClose={() => setConfirmDiscard(false)}>
          <p>What you typed for <b>{s?.matter.name || 'this matter'}</b> is deleted from this browser.</p>
          <div className="actions">
            <button className="ghost" data-autofocus onClick={() => setConfirmDiscard(false)}>Keep editing</button>
            <button className="primary danger" onClick={() => { setConfirmDiscard(false); reset(); }}>Discard</button>
          </div>
        </Modal>
      )}
    </div>
  );
}

// ---------- Components ----------

// ---------- Glyphs (decorative; the words next to them carry the meaning) ----------
const LaptopIcon = () => (
  <svg className="ico" viewBox="0 0 16 16" aria-hidden focusable="false"><rect x="2.5" y="3" width="11" height="7.5" rx="1" fill="none" stroke="currentColor" strokeWidth="1.5" /><path d="M1 12.75h14" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" /></svg>
);
const CloudIcon = () => (
  <svg className="ico" viewBox="0 0 16 16" aria-hidden focusable="false"><path d="M4.5 12.5h7.25a2.75 2.75 0 0 0 .35-5.48A4 4 0 0 0 4.4 6.6 2.95 2.95 0 0 0 4.5 12.5Z" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" /></svg>
);
const CheckIcon = () => (
  <svg className="ico" viewBox="0 0 16 16" aria-hidden focusable="false"><path d="m3.5 8.5 3 3 6-7" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" /></svg>
);
/** The brand mark: an embossed seal (a rosette with a pressed ring), the thing that closes the room. */
const SealMark = () => (
  <svg className="seal" viewBox="-0.5 -0.5 25 25" aria-hidden focusable="false">
    <path fill="currentColor" d="M21.90 12.00Q23.91 14.10 21.30 15.39Q22.48 18.05 19.58 18.36Q19.78 21.27 16.95 20.57Q16.14 23.37 13.72 21.75Q12.00 24.10 10.28 21.75Q7.86 23.37 7.05 20.57Q4.22 21.27 4.42 18.36Q1.52 18.05 2.70 15.39Q0.09 14.10 2.10 12.00Q0.09 9.90 2.70 8.61Q1.52 5.95 4.42 5.64Q4.22 2.73 7.05 3.43Q7.86 0.63 10.28 2.25Q12.00 -0.10 13.72 2.25Q16.14 0.63 16.95 3.43Q19.78 2.73 19.58 5.64Q22.48 5.95 21.30 8.61Q23.91 9.90 21.90 12.00Z" />
    <circle className="seal-ring" cx="12" cy="12" r="6.4" fill="none" stroke="#fff" strokeWidth="1.3" />
    <circle className="seal-ring" cx="12" cy="12" r="3.6" fill="none" stroke="#fff" strokeWidth="0.9" opacity="0.75" />
  </svg>
);

const MoonIcon = () => (
  <svg className="ico" viewBox="0 0 16 16" aria-hidden focusable="false"><path d="M13.2 10.1A5.6 5.6 0 0 1 5.9 2.8a5.6 5.6 0 1 0 7.3 7.3Z" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" /></svg>
);
const SunIcon = () => (
  <svg className="ico" viewBox="0 0 16 16" aria-hidden focusable="false"><circle cx="8" cy="8" r="3" fill="none" stroke="currentColor" strokeWidth="1.5" /><path d="M8 1.2v1.6M8 13.2v1.6M1.2 8h1.6M13.2 8h1.6M3.2 3.2l1.1 1.1M11.7 11.7l1.1 1.1M3.2 12.8l1.1-1.1M11.7 4.3l1.1-1.1" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" /></svg>
);

// Light is the default (it matches the demo video); dark is a choice remembered in this browser.
// index.html applies a saved choice before the first paint, so there is no flash.
const THEME_KEY = 'sealroom-theme';
function useTheme(): [boolean, () => void] {
  const [dark, setDark] = useState(() => document.documentElement.dataset.theme === 'dark');
  useEffect(() => {
    const root = document.documentElement;
    if (dark) root.dataset.theme = 'dark'; else delete root.dataset.theme;
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', dark ? '#19202a' : '#ffffff');
    try { localStorage.setItem(THEME_KEY, dark ? 'dark' : 'light'); } catch { /* storage unavailable: the choice lasts for this page only */ }
  }, [dark]);
  return [dark, () => setDark((d) => !d)];
}

const STEP_TITLES: Record<Step, string> = { start: 'Start', setup: 'Matter and requests', protocol: 'Checklist', load: 'Mailbox', review: 'Review', results: 'Results' };

function DeviceChip({ device }: { device: DeviceStatus }) {
  const t = device.state === 'ready' ? 'On-device model ready' : device.state === 'downloading' ? `On-device model downloading ${Math.round(device.progress * 100)}%` : device.state === 'downloadable' ? 'On-device model not downloaded' : device.state === 'unsupported' ? 'No on-device model on this laptop' : 'Checking on-device model…';
  return <span className={`chip device ${device.state}`} role="status"><LaptopIcon /><span>{t}</span></span>;
}

function ModelPanel({ device, onPrepare }: { device: DeviceStatus; onPrepare: () => void }) {
  if (device.state === 'ready') return <p className="model-ready"><LaptopIcon /> Gemini Nano is ready on this laptop.</p>;
  if (device.state === 'downloading') return <Progress done={Math.round(device.progress * 100)} total={100} label="Downloading the on-device model (one time, a few minutes). You can set up a matter meanwhile." name="On-device model download" />;
  if (device.state === 'downloadable') return <div className="callout soft"><span>Private review uses Gemini Nano, built into Chrome.</span> <button className="primary" onClick={onPrepare}>Prepare on-device model</button> <span className="small muted">One-time download; you can set up a matter meanwhile.</span></div>;
  if (device.state === 'unsupported') return (
    <div className="callout info">
      <CloudIcon />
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

/** Where you are in the five steps, and where each one runs; finished steps stay visible and open on click. */
function StepRail({ s, step, go, reviewInCloud }: { s: Session; step: Step; go: (st: Step) => void; reviewInCloud: boolean }) {
  const doneUpTo = s.queue.length && s.queue.every((id) => s.results[id]) ? 4 : s.queue.length ? 3 : s.protocol ? 1 : -1;
  const idx = STEPS.findIndex((x) => x.key === step);
  return (
    <nav className="rail" aria-label="Steps">
      <ol>
        {STEPS.map((x, i) => {
          const done = i <= doneUpTo && i !== idx;
          // The mailbox step can't be reopened once emails are loaded (it would start a new review).
          const reachable = i !== idx && (i <= doneUpTo + 1) && !(x.key === 'load' && s.emails.length) && !(x.key === 'setup' && s.protocol && s.emails.length);
          const cloud = x.key === 'protocol' || (x.key === 'review' && reviewInCloud);
          const where = x.key === 'protocol'
            ? (s.protocolEngine === 'SAVED' ? 'Saved copy' : 'Google Cloud')
            : x.key === 'review' ? (reviewInCloud ? 'Google Cloud (sample)' : 'On this laptop') : 'On this laptop';
          return (
            <li key={x.key} className={cloud ? 'cloud' : 'local'}>
              <button className={`railstep ${i === idx ? 'now' : done ? 'done' : ''}`} disabled={!reachable} aria-current={i === idx ? 'step' : undefined} onClick={() => go(x.key)}>
                <span className="n">{done ? <CheckIcon /> : i + 1}</span>
                <span className="rs-text">
                  <span className="rs-label">{x.label}</span>
                  <span className="rs-where">{cloud ? <CloudIcon /> : <LaptopIcon />}{where}</span>
                </span>
                {done && <span className="sr-only"> (done)</span>}
              </button>
            </li>
          );
        })}
      </ol>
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
  return <div className="steptitle"><span className="n" aria-hidden>{n}</span><h2 tabIndex={-1}><span className="sr-only">Step {n}: </span>{title}</h2>{note && <div className="note">{note}</div>}</div>;
}

function EngineTag({ e, detail, words }: { e: Engine; detail?: string; words?: string }) {
  return (
    <span className={`engine ${e}`} title={e === 'RULE' || e === 'SAVED' ? 'Decided without AI' : `inferenceSource: ${e}`}>
      {e === 'ON_DEVICE' ? <LaptopIcon /> : e === 'IN_CLOUD' ? <CloudIcon /> : <span className="sect" aria-hidden>§</span>}
      <span>{words ?? ENGINE_WORDS[e]}{detail ? ` · ${detail}` : ''}</span><code>{e}</code>
    </span>
  );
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

function Progress({ done, total, label, name }: { done: number; total: number; label?: string; name?: string }) {
  const p = total ? done / total : 0;
  return (
    <div className="progress">
      <div className="bar" role="progressbar" aria-label={name ?? 'Progress'} aria-valuemin={0} aria-valuemax={total} aria-valuenow={done}><div style={{ width: `${p * 100}%` }} /></div>
      <span className="progress-label">{label ?? `${done} / ${total}`}</span>
    </div>
  );
}

// Text fields never get third-party writing extensions (they would read client names) or cloud spellcheck.
const NO_EXTENSIONS = { 'data-gramm': 'false', 'data-gramm_editor': 'false', 'data-enable-grammarly': 'false', 'data-lt-active': 'false' } as const;

/**
 * A comma-separated list typed as free text. The field keeps exactly what the user types (spaces, commas,
 * half-typed names); the parsed list is passed up on every change and the text is tidied when the field loses focus.
 */
function ListField({ label, hint, value, onChange, placeholder, privateText }: { label: string; hint?: string; value: string[]; onChange: (v: string[]) => void; placeholder?: string; privateText?: boolean }) {
  const [text, setText] = useState(value.join(', '));
  const last = useRef(value);
  // If the list changes from outside (another matter loaded), show it.
  useEffect(() => {
    if (value.join('\u0000') !== last.current.join('\u0000')) { setText(value.join(', ')); last.current = value; }
  }, [value]);
  const id = useId();
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      {hint && <span className="hint" id={`${id}-hint`}>{hint}</span>}
      <input id={id} value={text} placeholder={placeholder} aria-describedby={hint ? `${id}-hint` : undefined} autoComplete="off" spellCheck={privateText ? false : undefined} {...NO_EXTENSIONS}
        onChange={(e) => { const v = splitList(e.target.value); setText(e.target.value); last.current = v; onChange(v); }}
        onBlur={() => setText(last.current.join(', '))} />
    </div>
  );
}

function TextField({ label, hint, value, onChange, placeholder, rows, privateText }: { label: string; hint?: string; value: string; onChange: (v: string) => void; placeholder?: string; rows?: number; privateText?: boolean }) {
  const id = useId();
  const common = { id, value, placeholder, 'aria-describedby': hint ? `${id}-hint` : undefined, spellCheck: privateText ? false : undefined, ...NO_EXTENSIONS };
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      {hint && <span className="hint" id={`${id}-hint`}>{hint}</span>}
      {rows ? <textarea rows={rows} {...common} onChange={(e) => onChange(e.target.value)} /> : <input autoComplete="off" {...common} onChange={(e) => onChange(e.target.value)} />}
    </div>
  );
}

function Setup({ s, setS, online, onPreview, onBack }: { s: Session; setS: (s: Session) => void; online: boolean; onPreview: () => void; onBack: () => void }) {
  const m = s.matter;
  const upd = (patch: Partial<Matter>) => setS({ ...s, matter: { ...m, ...patch } });
  return (
    <section className="sheet">
      <StepTitle n={1} title={m.isSample ? 'The sample matter (fictional)' : 'Set up the matter'} />
      <div className="grid">
        <fieldset className="zone-panel local">
          <legend><LaptopIcon /> Stays on this laptop</legend>
          <TextField label="Matter name" value={m.name} onChange={(name) => upd({ name })} placeholder="e.g. Client v. Employer" privateText />
          <ListField label="Our counsel (names)" hint="Separate names with commas." value={m.counselNames} onChange={(counselNames) => upd({ counselNames })} placeholder="Priya Shah, Tom Okafor" privateText />
          <ListField label="Our counsel (email domains)" hint="Any email to or from these people is marked privileged by a fixed rule." value={m.counselDomains} onChange={(counselDomains) => upd({ counselDomains })} placeholder="ourfirm.example" privateText />
          <ListField label="Names to hide from the cloud" hint="Separate names with commas. Each is replaced with a placeholder before anything is sent." value={m.hiddenNames} onChange={(hiddenNames) => upd({ hiddenNames })} placeholder="client, employer, managers" privateText />
        </fieldset>
        <fieldset className="zone-panel cloud">
          <legend><CloudIcon /> Goes to the cloud once (names hidden)</legend>
          <TextField label="The other side's document requests" value={m.requests} onChange={(requests) => upd({ requests })} rows={9} />
          <TextField label="Case issues in 3–5 lines" value={m.issues} onChange={(issues) => upd({ issues })} rows={4} />
        </fieldset>
      </div>
      <div className="actions sticky">
        {!m.requests.trim() && <span className="small muted push">Paste the document requests to continue.</span>}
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
          <li key={id} className={`slip ${verdictKind(r)}`}>
            <div className="row1"><Verdict r={r} /><span className="subj">{e.subject}</span><span className="date">{e.date.slice(0, 10)}</span></div>
            {r.evidenceQuote && r.quoteVerified && <blockquote>“{r.evidenceQuote}”</blockquote>}
            {r.error && <p className="small reason">{r.attorneyReason}</p>}
            <div className="row2"><EngineTags r={r} /><span className="muted small">{r.error ? 'not read' : r.engines.every((en) => en === 'RULE') ? 'rule' : `${(r.ms / 1000).toFixed(1)} s`}</span></div>
          </li>
        );
      })}
    </ul>
  );
}

function verdictKind(r: ReviewResult) {
  if (r.error && !r.privileged) return 'unsure';
  if (r.privileged) return 'priv';
  if (r.needsAttorney) return 'unsure';
  if (r.hot) return 'hot';
  return r.responsive === 'yes' ? 'yes' : 'no';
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
const EMPTY_TAB: Record<Tab, string> = {
  hot: 'No hot documents. Emails that match the signs of a hot document appear here.',
  responsive: 'No responsive emails yet.',
  privileged: 'No privileged emails. Emails to or from your counsel list appear here.',
  attorney: 'Nothing waiting for an attorney.',
  no: 'No emails marked not responsive.',
  failed: 'Every email was read.',
};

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
  return <p className="muted small">Cloud use for this matter: {u.calls} {u.calls === 1 ? 'call' : 'calls'}, {u.input.toLocaleString('en')} input and {u.output.toLocaleString('en')} output tokens.</p>;
}

function Results({ s, setS, gold, onReview, onReset }: { s: Session; setS: (s: Session) => void; gold: GoldLabel[]; onReview: () => void; onReset: () => void }) {
  const [tab, setTabRaw] = useState<Tab>('hot');
  const [open, setOpen] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const setTab = (t: Tab) => { setTabRaw(t); setOpen(null); };
  const readerRef = useRef<HTMLDivElement>(null);
  // Opening an email moves focus to the reader (on narrow screens it sits below the list, so it is also scrolled into view).
  const openEmail = (id: string) => {
    setOpen(id);
    requestAnimationFrame(() => { readerRef.current?.focus({ preventScroll: true }); if (window.matchMedia('(max-width: 860px)').matches) readerRef.current?.scrollIntoView({ block: 'start' }); });
  };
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
    <section className="sheet">
      <StepTitle n={5} title="Results" note={<SentCounter s={s} reviewed={res.length} />} />
      {m && m.failed > 0 && (
        <div className="callout error-soft">
          <b>{m.failed} of {m.failed + m.n} emails could not be read.</b> They are in the "Not read" tab and are left out of every number below. Fix the cause shown on each, then go back to the review and press Resume.
        </div>
      )}
      {mUsable && (
        <div className="metrics">
          <dl>
            <div><dt>responsive caught</dt><dd>{pct(m.responsiveRecall)}</dd></div>
            <div><dt>precision</dt><dd>{pct(m.responsivePrecision)}</dd></div>
            <div><dt>hot caught</dt><dd>{pct(m.hotRecall)}</dd></div>
            <div><dt>hot precision</dt><dd>{pct(m.hotPrecision)}</dd></div>
            {s.matter.isSample && <div><dt>privileged caught</dt><dd>{pct(m.privilegedRecall)}</dd></div>}
            <div><dt>sent to the attorney</dt><dd>{pct(m.attorneyShare)}</dd></div>
            <div className="pace"><dt>emails per hour (manual: 50–60)</dt><dd>{perHour(s, m.secondsPerEmail)}</dd></div>
          </dl>
          <p className="metrics-note">{s.matter.isSample ? `Measured on all ${m.n} sample emails reviewed, against the answer key we wrote for this fictional set.` : `Measured on ${m.n} practice emails the cloud wrote from the requests alone and mixed into this run.`} "Caught" counts emails marked responsive or sent to the attorney queue, so read it together with the share sent to the attorney. Emails per hour is measured on the clock over the whole run.</p>
        </div>
      )}
      {m && !mUsable && <p className="callout soft">No emails were read, so there is no accuracy to show.</p>}
      <CloudUseLine s={s} />
      <div className="tabs" role="group" aria-label="Show emails">
        {([['hot', 'Hot'], ['responsive', 'Responsive'], ['privileged', 'Privileged'], ['attorney', 'Needs attorney'], ['no', 'Not responsive'], ...(groups.failed.length ? [['failed', 'Not read']] : [])] as [Tab, string][]).map(([k, label]) => (
          <button key={k} className={`tab ${k} ${tab === k ? 'on' : ''}`} aria-pressed={tab === k} onClick={() => setTab(k)}>{label} <span className="count">{groups[k].length}</span></button>
        ))}
      </div>
      <div className="split">
        <ul className="list" aria-label={`${groups[tab].length} emails`}>
          {groups[tab].length === 0 && <li className="empty">{EMPTY_TAB[tab]}</li>}
          {groups[tab].map((x) => {
            const e = emailOf(x.id);
            return (
              <li key={x.id}>
                <button className={`item ${open === x.id ? 'sel' : ''}`} aria-current={open === x.id ? 'true' : undefined} onClick={() => openEmail(x.id)}>
                  <Verdict r={x} /><span className="subj">{e.subject}</span><span className="meta">{e.from.replace(/<.*>/, '')} · {e.date.slice(0, 10)}</span>{x.attorneyReason && <span className="reason">{x.attorneyReason}</span>}
                </button>
              </li>
            );
          })}
        </ul>
        <div className="reader" ref={readerRef} tabIndex={-1} aria-label="Selected email">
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
          ) : <p className="reader-empty">Select an email to see why it was tagged.</p>}
        </div>
      </div>
      <div className="export">
        <h3>Sign-off and export</h3>
        <label className="signoff"><input type="checkbox" checked={s.signedOff} onChange={(e) => setS({ ...s, signedOff: e.target.checked })} /> <span>I am the attorney (or supervised by one) and I reviewed these tags.</span></label>
        {!s.signedOff && <p className="small muted" id="export-hint">Exports are enabled after the sign-off.</p>}
        <div className="actions">
          <button className="ghost" onClick={onReview}>Back to review</button>
          <button className="ghost danger-text" onClick={onReset}>Delete this matter from the browser</button>
          <button className="primary" aria-describedby={s.signedOff ? undefined : 'export-hint'} disabled={!s.signedOff} onClick={() => exportCsv('privilege-log.csv', [['Date', 'From', 'To', 'Description'], ...privilegeLog.map((x) => { const e = emailOf(x.id); return [e.date.slice(0, 10), e.from, e.to.join('; '), x.privilegeLogLine || FALLBACK_LOG_LINE]; })])}>Export privilege log ({privilegeLog.length})</button>
          <button className="primary" aria-describedby={s.signedOff ? undefined : 'export-hint'} disabled={!s.signedOff} onClick={() => exportCsv('responsive-list.csv', [['File', 'Date', 'Subject', 'Requests', 'Hot'], ...responsiveList.map((x) => { const e = emailOf(x.id); return [x.id, e.date.slice(0, 10), e.subject, x.categories.join(' '), x.hot ? 'yes' : '']; })])}>Export responsive list ({responsiveList.length})</button>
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

/** A real dialog: focus moves in on open, Tab stays inside, Escape or the close button closes, focus returns to the opener. */
function Modal({ title, children, onClose }: { title: string; children: React.ReactNode; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const closeRef = useRef(onClose);
  useEffect(() => { closeRef.current = onClose; });
  const titleId = useId();
  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    const box = ref.current!;
    const focusables = () => [...box.querySelectorAll<HTMLElement>('button:not([disabled]), [href], input:not([disabled]), textarea, select, [tabindex]:not([tabindex="-1"])')];
    (box.querySelector<HTMLElement>('[data-autofocus]') ?? box.querySelector<HTMLElement>('.actions button:not([disabled])') ?? focusables()[0])?.focus({ preventScroll: true });
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.preventDefault(); closeRef.current(); return; }
      if (e.key !== 'Tab') return;
      const f = focusables();
      if (!f.length) return;
      const first = f[0], last = f[f.length - 1];
      if (!box.contains(document.activeElement)) { e.preventDefault(); first.focus(); }
      else if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    };
    document.addEventListener('keydown', onKey);
    document.body.classList.add('modal-open');
    return () => {
      document.removeEventListener('keydown', onKey);
      document.body.classList.remove('modal-open');
      if (opener && document.contains(opener)) opener.focus({ preventScroll: true });
    };
  }, []);
  return (
    <div className="overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="modal" role="dialog" aria-modal="true" aria-labelledby={titleId} ref={ref}>
        <div className="modal-head">
          <h2 id={titleId}>{title}</h2>
          <button className="close" onClick={onClose} aria-label="Close"><svg viewBox="0 0 16 16" aria-hidden focusable="false"><path d="m4 4 8 8M12 4l-8 8" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" /></svg></button>
        </div>
        {children}
      </div>
    </div>
  );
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
