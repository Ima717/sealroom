import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import './App.css';
import { APP_NAME, TAGLINE } from './brand';
import { TIER } from './firebase-config';
import { buildCanaries, isCanary, mixIn } from './lib/canaries';
import { checkDevice, prepareDevice, type DeviceStatus } from './lib/device';
import { parseEml, parseFiles } from './lib/eml';
import { evaluate } from './lib/evaluate';
import { installLeakGuard, leakStats, onLeakStats, protectText } from './lib/leakGuard';
import { buildProtocol, protocolPayload, reviewEmail } from './lib/review';
import { describeError } from './lib/aiErrors';
import { cloudUsage } from './lib/cloudBudget';
import { clearSession, loadSession, saveSession, type Session } from './lib/store';
import type { Engine, GoldLabel, Matter, ReviewResult } from './lib/types';
import { sampleMatter } from './sampleProtocol';

installLeakGuard();

type Step = 'start' | 'setup' | 'protocol' | 'load' | 'review' | 'results';

const ENGINE_WORDS: Record<Engine, string> = {
  ON_DEVICE: 'Read on this laptop',
  IN_CLOUD: 'Read by Google Cloud',
  RULE: 'Matched by rule, no AI',
};

const emptyMatter = (): Matter => ({ name: '', counselNames: [], counselDomains: [], hiddenNames: [], requests: '', issues: '', isSample: false });
const newSession = (matter: Matter): Session => ({ matter, protocol: null, protocolEngine: null, emails: [], canaryLabels: [], queue: [], results: {}, overrides: {}, unreadable: [], signedOff: false });
const splitList = (s: string) => s.split(/[,\n]/).map((x) => x.trim()).filter(Boolean);
const pct = (x: number | null) => (x === null ? '–' : `${Math.round(x * 100)}%`);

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
  const [running, setRunning] = useState(false);
  const runRef = useRef(false);
  const [gold, setGold] = useState<GoldLabel[]>([]);

  useEffect(() => {
    checkDevice().then(setDevice);
    const on = () => setOnline(true), off = () => setOnline(false);
    window.addEventListener('online', on);
    window.addEventListener('offline', off);
    const unsub = onLeakStats(() => setLeak(leakStats()));
    loadSession().then((saved) => {
      if (saved) {
        setS(saved);
        saved.emails.forEach((e) => protectText(e.body));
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
    setS(newSession({ ...sampleMatter, requests, issues }));
    setStep('setup');
  };
  const startNew = () => { setS(newSession(emptyMatter())); setStep('setup'); };
  const reset = async () => { runRef.current = false; setRunning(false); await clearSession(); setS(null); setStep('start'); };

  // ---------- Protocol (cloud) ----------
  const sendProtocol = async () => {
    if (!s) return;
    setPreview(false); setBusy('Building the review checklist in the cloud…'); setError(null);
    try {
      const { protocol, engine } = await buildProtocol(s.matter);
      setS({ ...s, protocol, protocolEngine: engine });
      setStep('protocol');
    } catch (e) {
      setError(describeError(e, 'The cloud could not build the checklist.'));
    } finally { setBusy(null); }
  };

  // ---------- Load emails ----------
  const finishLoad = async (emails: Session['emails'], unreadable: string[]) => {
    if (!s?.protocol) return;
    emails.forEach((e) => protectText(e.body));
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
    setS({ ...s, emails: all, queue, canaryLabels, unreadable, results: {}, signedOff: false });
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
    for (const id of cur.queue) {
      if (!runRef.current) break;
      if (cur.results[id]) continue;
      const email = cur.emails.find((e) => e.id === id)!;
      let r;
      try {
        r = await reviewEmail(email, cur.matter, cur.protocol!, isCanary(id) ? 0 : 0.1);
      } catch (e) {
        // A problem that would hit every following call: pause here; Resume continues with this email.
        setError(describeError(e, 'The review stopped.'));
        break;
      }
      if (r.evidenceQuote) protectText(r.evidenceQuote);
      if (r.privilegeLogLine) protectText(r.privilegeLogLine);
      cur = { ...cur, results: { ...cur.results, [id]: r } };
      setS(cur);
    }
    runRef.current = false; setRunning(false);
    if (cur.queue.every((id) => cur.results[id])) setStep('results');
  }, [s]);
  const pause = () => { runRef.current = false; };

  const reviewBlocked = !s?.matter.isSample && device.state !== 'ready';
  const done = s ? s.queue.filter((id) => s.results[id]).length : 0;
  const clientDone = s ? s.queue.filter((id) => s.results[id] && !isCanary(id)).length : 0;

  return (
    <div className="app">
      <header className="top">
        <div className="brand" onClick={() => setStep(s ? step : 'start')}>
          <span className="mark" aria-hidden>◆</span> {APP_NAME}
          {s?.matter.name && <span className="matter"> · {s.matter.name}</span>}
        </div>
        <div className="chips">
          <DeviceChip device={device} />
          <span className="chip" title="Every outgoing request is checked for 6-word runs of client text before it leaves the browser.">
            Client text sent: <b>none</b> · {leak.checked} outgoing {leak.checked === 1 ? 'call' : 'calls'} checked{leak.blocked ? ` · ${leak.blocked} blocked` : ''}
          </span>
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
            <div className="cards">
              <button className="card featured" onClick={startSample}>
                <b>Try the sample case</b>
                <span>A fictional wage-and-hour matter with 200 invented emails and hand labels, so you can see accuracy.</span>
              </button>
              <button className="card" onClick={startNew}>
                <b>New matter</b>
                <span>Your document requests and your client's mailbox export (.eml or .mbox).</span>
              </button>
            </div>
            <ModelPanel device={device} onPrepare={prepare} />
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
            <StepTitle n={4} title="Private review" note={<SentCounter s={s} reviewed={clientDone} />} />
            {reviewBlocked && (
              <div className="callout">
                {device.state === 'downloading' ? `Waiting for the on-device model (${Math.round(device.progress * 100)}%). Client emails are only ever read on this laptop, so review starts when it is ready.` :
                 device.state === 'unsupported' ? 'This laptop cannot run private review (needs desktop Chrome with on-device AI). Client emails are never sent to the cloud instead. Try the sample case to see the flow.' :
                 <>Private review needs the on-device model. <button className="primary" onClick={prepare}>Prepare on-device model</button></>}
              </div>
            )}
            {s.matter.isSample && device.state !== 'ready' && <div className="callout soft"><span>The on-device model is not available here, so this <b>fictional</b> sample will be read by Google Cloud instead. Real client files never fall back to the cloud.</span></div>}
            <Progress done={done} total={s.queue.length} />
            <div className="actions">
              {!running ? <button className="primary" disabled={reviewBlocked} onClick={run}>{done ? 'Resume review' : 'Start private review'}</button> : <button className="ghost" onClick={pause}>Pause</button>}
              {done > 0 && <button className="ghost" onClick={() => setStep('results')}>See results so far</button>}
            </div>
            <Feed s={s} />
          </section>
        )}

        {step === 'results' && s && (
          <Results s={s} setS={setS} gold={s.matter.isSample ? gold : s.canaryLabels} onReview={() => setStep('review')} onReset={reset} />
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
    </div>
  );
}

// ---------- Components ----------

function DeviceChip({ device }: { device: DeviceStatus }) {
  const t = device.state === 'ready' ? 'On-device model ready' : device.state === 'downloading' ? `On-device model downloading ${Math.round(device.progress * 100)}%` : device.state === 'downloadable' ? 'On-device model not downloaded' : device.state === 'unsupported' ? 'On-device model not available here' : 'Checking on-device model…';
  return <span className={`chip device ${device.state}`}>{t}</span>;
}

function ModelPanel({ device, onPrepare }: { device: DeviceStatus; onPrepare: () => void }) {
  if (device.state === 'ready') return <p className="muted small">Gemini Nano is ready on this laptop.</p>;
  if (device.state === 'downloading') return <Progress done={Math.round(device.progress * 100)} total={100} label="Downloading the on-device model (one time, a few minutes). You can set up a matter meanwhile." />;
  if (device.state === 'downloadable') return <div className="callout soft">Private review uses Gemini Nano, built into Chrome. <button className="primary" onClick={onPrepare}>Prepare on-device model</button> <span className="small muted">One-time download; you can set up a matter meanwhile.</span></div>;
  if (device.state === 'unsupported') return <div className="callout soft">This browser can't run the on-device model. {device.detail} You can still try the fictional sample; real client files need desktop Chrome with on-device AI.</div>;
  return null;
}

function StepTitle({ n, title, note }: { n: number; title: string; note?: React.ReactNode }) {
  return <div className="steptitle"><span className="n">{n}</span><h2>{title}</h2>{note && <div className="note">{note}</div>}</div>;
}

function EngineTag({ e, detail }: { e: Engine; detail?: string }) {
  return <span className={`engine ${e}`} title={`inferenceSource: ${e}`}>{ENGINE_WORDS[e]}{detail ? ` · ${detail}` : ''}<code>{e}</code></span>;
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
            <div className="row2">{r.engines.map((en) => <EngineTag key={en} e={en} />)}<span className="muted small">{(r.ms / 1000).toFixed(1)} s</span></div>
          </li>
        );
      })}
    </ul>
  );
}

function Verdict({ r }: { r: ReviewResult }) {
  if (r.privileged) return <span className={`pill priv`}>{r.atRisk ? 'Privilege at risk' : 'Privileged'}</span>;
  if (r.needsAttorney) return <span className="pill unsure">Needs attorney</span>;
  if (r.hot) return <span className="pill hot">Hot</span>;
  if (r.responsive === 'yes') return <span className="pill yes">Responsive {r.categories.join(', ')}</span>;
  return <span className="pill no">Not responsive</span>;
}

type Tab = 'hot' | 'responsive' | 'privileged' | 'attorney' | 'no';

/** Honest counter: client matters never send email text; the fictional sample may have used the cloud. */
function SentCounter({ s, reviewed }: { s: Session; reviewed: number }) {
  if (!s.matter.isSample) return <span className="counter">{reviewed} client documents reviewed · <b>0 client documents sent</b></span>;
  const viaCloud = Object.values(s.results).filter((r) => r.engines.includes('IN_CLOUD')).length;
  return (
    <span className="counter">
      {reviewed} sample emails reviewed · <b>{viaCloud ? `${viaCloud} read by Google Cloud (fictional sample)` : '0 sent to the cloud'}</b>
    </span>
  );
}

function CloudUseLine() {
  const u = cloudUsage();
  if (!u.calls) return null;
  return <p className="muted small">Cloud use in this tab: {u.calls} calls, {u.input.toLocaleString('en')} input and {u.output.toLocaleString('en')} output tokens.</p>;
}

function Results({ s, setS, gold, onReview, onReset }: { s: Session; setS: (s: Session) => void; gold: GoldLabel[]; onReview: () => void; onReset: () => void }) {
  const [tab, setTab] = useState<Tab>('hot');
  const [open, setOpen] = useState<string | null>(null);
  const res = useMemo(() => s.queue.filter((id) => s.results[id] && !isCanary(id)).map((id) => ({ ...s.results[id], ...s.overrides[id] })), [s]);
  const groups: Record<Tab, ReviewResult[]> = {
    hot: res.filter((r) => r.hot && !r.privileged),
    responsive: res.filter((r) => r.responsive === 'yes' && !r.privileged && !r.needsAttorney),
    privileged: res.filter((r) => r.privileged),
    attorney: res.filter((r) => r.needsAttorney),
    no: res.filter((r) => r.responsive === 'no' && !r.privileged && !r.needsAttorney),
  };
  const evalSet = s.matter.isSample ? gold : gold;
  const evalResults = s.queue.filter((id) => s.results[id] && (s.matter.isSample ? !isCanary(id) : isCanary(id))).map((id) => s.results[id]);
  const m = evalSet.length ? evaluate(evalResults, evalSet) : null;
  const email = open ? s.emails.find((e) => e.id === open) : null;
  const r = open ? res.find((x) => x.id === open) : null;

  const exportCsv = (name: string, rows: string[][]) => {
    const csv = rows.map((row) => row.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(',')).join('\n');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
    a.download = name;
    a.click();
  };
  const emailOf = (id: string) => s.emails.find((e) => e.id === id)!;

  return (
    <section>
      <StepTitle n={5} title="Results" note={<SentCounter s={s} reviewed={res.length} />} />
      {m && (
        <div className="metrics">
          <div><b>{pct(m.responsiveRecall)}</b><span>responsive caught</span></div>
          <div><b>{pct(m.responsivePrecision)}</b><span>precision</span></div>
          <div><b>{pct(m.hotRecall)}</b><span>hot caught</span></div>
          {s.matter.isSample && <div><b>{pct(m.privilegedRecall)}</b><span>privileged caught</span></div>}
          <div><b>{m.secondsPerEmail ? (3600 / m.secondsPerEmail).toFixed(0) : '–'}</b><span>emails per hour (manual: 50–60)</span></div>
          <CloudUseLine />
          <p className="muted small">{s.matter.isSample ? `Measured against the sample's ${m.n} hand labels.` : `Measured on ${m.n} practice emails the cloud wrote from the requests alone and mixed into this run.`} "Caught" counts emails marked responsive or sent to the attorney queue. Misses are listed under Needs attorney.</p>
        </div>
      )}
      <div className="tabs">
        {([['hot', 'Hot'], ['responsive', 'Responsive'], ['privileged', 'Privileged'], ['attorney', 'Needs attorney'], ['no', 'Not responsive']] as [Tab, string][]).map(([k, label]) => (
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
              <div className="row2">{r.engines.map((en) => <EngineTag key={en} e={en} />)}</div>
              {r.privilegeLogLine && <p className="logline"><b>Privilege log:</b> {r.privilegeLogLine}</p>}
              {r.reason && <p className="small">{r.reason}</p>}
              <div className="body">{highlight(email.body, r.quoteVerified ? r.evidenceQuote : '')}</div>
              {email.attachments.length > 0 && <p className="callout soft small">Attachment not read: {email.attachments.join(', ')}. A person should review it.</p>}
              <div className="actions">
                <button className="ghost" onClick={() => setS({ ...s, overrides: { ...s.overrides, [r.id]: { responsive: 'yes', needsAttorney: false } } })}>Mark responsive</button>
                <button className="ghost" onClick={() => setS({ ...s, overrides: { ...s.overrides, [r.id]: { responsive: 'no', hot: false, needsAttorney: false } } })}>Mark not responsive</button>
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
          <button className="primary" disabled={!s.signedOff} onClick={() => exportCsv('privilege-log.csv', [['Date', 'From', 'To', 'Description'], ...groups.privileged.map((x) => { const e = emailOf(x.id); return [e.date.slice(0, 10), e.from, e.to.join('; '), x.privilegeLogLine]; })])}>Export privilege log</button>
          <button className="primary" disabled={!s.signedOff} onClick={() => exportCsv('responsive-list.csv', [['File', 'Date', 'Subject', 'Requests', 'Hot'], ...res.filter((x) => x.responsive === 'yes' && !x.privileged).map((x) => { const e = emailOf(x.id); return [x.id, e.date.slice(0, 10), e.subject, x.categories.join(' '), x.hot ? 'yes' : '']; })])}>Export responsive list</button>
        </div>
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
  return <div className="overlay" onClick={onClose}><div className="modal" onClick={(e) => e.stopPropagation()}><h2>{title}</h2>{children}</div></div>;
}

function HowItWorks({ onClose }: { onClose: () => void }) {
  return (
    <Modal title="How it works" onClose={onClose}>
      <ol className="how">
        <li><b>The cloud reads the requests.</b> The other side's document requests, with names hidden, go once to Gemini in the cloud (Firebase AI Logic, <code>ONLY_IN_CLOUD</code>). It returns a checklist.</li>
        <li><b>Your laptop reads the client.</b> Each client email is read by Gemini Nano in Chrome (<code>ONLY_ON_DEVICE</code>). That mode never falls back to the cloud: before the model is ready it waits or fails, while <code>PREFER_ON_DEVICE</code> would quietly use the cloud.</li>
        <li><b>Rules where rules are better.</b> Privilege comes from your counsel list, not a guess. An answer whose quote is not found word for word in the email goes to the attorney queue. A random 10% of the not-responsive pile is spot-checked.</li>
        <li><b>Accuracy on every matter.</b> The cloud writes fictional practice emails from the requests alone; they are mixed in unseen, never exported, and measure how well this run did.</li>
        <li><b>A guard on the way out.</b> Every outgoing request (fetch, XMLHttpRequest, beacons) is checked for 6-word runs of client text, quotes or log lines, and blocked if it contains any.</li>
        <li><b>Your call.</b> Results are drafts. Exports need an attorney's sign-off. Everything is stored only in this browser; "Delete this matter" wipes it.</li>
      </ol>
      <p className="muted small">The fictional sample uses <code>PREFER_ON_DEVICE</code>, so on a machine without Nano it is read by Google Cloud and labelled that way. Real client files never are.</p>
      <div className="actions"><button className="primary" onClick={onClose}>Close</button></div>
    </Modal>
  );
}
