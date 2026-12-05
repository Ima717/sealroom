# Sealroom: private first-pass review

**The cloud reads the request. Your laptop reads the client.**

Sealroom helps attorneys and paralegals in employment cases (legal-aid clinics and small plaintiff firms) do the first pass over a client's own emails before responding to the other side's document requests. The requests go once to Gemini in the cloud and become a review checklist. Every client email is then read by Gemini Nano inside Chrome, on the laptop, through Firebase AI Logic hybrid inference. Client documents never leave the machine.

Built for #BuildHybridAI 2026 (Firebase AI Logic hybrid inference, Web/Chrome).

**Try it:** https://sealroom-a2a24.web.app (desktop Chrome; "Try the sample case" works on any machine).

## Who built it

Sealroom was designed and built by **Imronbek Donizoda** ([@Ima717](https://github.com/Ima717)), a final-year Computer Science student (Data Science and AI) at Eszterházy Károly Catholic University in Hungary, for #BuildHybridAI 2026. It went from a blank page to a deployed, tested app in two days (29–30 November 2026), with teammates helping on testing and filming.

What that work covered:

- **Choosing the problem.** Candidate ideas were scored against the official judging criteria with a calibrated rubric, then attacked for flaws, before Sealroom was picked: a real legal workflow where the split between cloud and device is the product itself.
- **Product and legal grounding.** The workflow and its limits come from the rules that govern it: the 30-day deadline for responses to document requests (FRCP 34), ABA Formal Opinion 512 on client consent for self-learning AI tools, and attorney sign-off before anything is produced.
- **Hybrid AI architecture.** Three Firebase AI Logic model instances, each with the inference mode its data allows; structured output on both engines; on-device input budgeting and splitting of long threads; a leak guard that checks every outgoing request for client text.
- **Safety by rules, not guesses.** Privilege from the counsel list, word-for-word evidence checks, contradiction and keyword safety nets, time limits, and a random spot-check routed to an attorney queue.
- **The full app.** Browser-side `.eml` and `.mbox` parsing, a resumable review queue in IndexedDB, results with measured accuracy, CSV exports behind an attorney sign-off, offline review, accessible keyboard use, and light and dark themes.
- **Cloud setup and security.** Firebase project, App Check with reCAPTCHA Enterprise, the paid Gemini tier with prepaid credit, a per-user quota and a per-tab call limit, hosting and deploys.
- **Evaluation.** A fictional 200-email case with an answer key, practice emails mixed into every run to measure accuracy on that matter, and a benchmark page for the on-device model. On the cloud path the sample measured 92–100% of responsive emails caught at 100% precision, with every privileged email caught by rule.
- **Testing and shipping.** First-time-user testing in Chrome, fixes for what it found, a design pass checked by a blind review, the demo video and the Devpost submission.

Built with AI coding assistants (Claude Code), which the competition rules allow. Imron directed the work, made the product and architecture decisions, set up and secured the cloud project, tested the app and shipped it.

## How Firebase AI Logic is used

Three `GenerativeModel` instances, one per configuration (`src/lib/models.ts`):

| Call | Mode | Model | Reads | Why |
|---|---|---|---|---|
| Build the review checklist | `ONLY_IN_CLOUD` | `gemini-3.5-flash-lite` | The other side's document requests, names replaced with placeholders, shown to the user before sending | Turning legal wording into a checklist needs a cloud model; no client documents. We measured the checklist call at 3.4 s on `gemini-3.5-flash-lite` against 23–46 s on `gemini-3.8-flash` with the same checklist quality, so the fast model does it |
| Write practice emails ("canaries") | `ONLY_IN_CLOUD` | `gemini-3.5-flash-lite` | The same masked requests | Fictional labelled emails, mixed unseen into each client run to measure accuracy on that matter |
| Review one **client** email | `ONLY_ON_DEVICE` | Gemini Nano, Chrome's built-in on-device model | One client email + the checklist | Client confidences stay on the laptop; hundreds of calls at no cost; works offline. `ONLY_ON_DEVICE` never falls back to the cloud (before the model is ready it waits or throws), whereas `PREFER_ON_DEVICE` would quietly use the cloud |
| Review one **sample** email | `PREFER_ON_DEVICE` | Nano, else `gemini-3.5-flash-lite` | The bundled fictional sample | So anyone can try the full flow without Nano; results are labelled with the engine that answered |

Every AI result shows which engine produced it, read from `response.inferenceSource`. Structured output is used on both sides (`responseConstraint` on-device, `responseSchema` / `responseJsonSchema` in the cloud).

Deterministic code does what rules do better: privilege by counsel names and domains, a verbatim check of every evidence quote (no match → attorney queue), a 10% spot-check of the not-responsive pile, token estimates and splitting (countTokens isn't available in hybrid mode), and a leak guard that blocks any outgoing request containing a 6-word run of client text.

## Run it locally

Requirements: Node 20+, desktop Chrome 139+ with on-device AI available (see `docs/firebase-setup.md` step 7 for flags and the model download).

1. Create a Firebase project with AI Logic (Gemini Developer API) and App Check with reCAPTCHA Enterprise (step by step: `docs/firebase-setup.md`).
2. The repo ships with our project's web config and reCAPTCHA site key in `src/firebase-config.ts` (public identifiers; App Check only accepts our hosted domains). To run your own copy, replace them with your project's values and change the project in `.firebaserc`.
3. `npm ci && npm run dev`, then open `http://localhost:5173`.
4. In development the App Check SDK prints a **debug token** in the browser console. Register it in the Firebase console (App Check → Apps → Manage debug tokens). Never commit it.
5. `spike.html` runs 30 sample emails through Nano and reports accuracy and seconds per email.

Deploy: `npm run build && firebase deploy --only hosting`.

## Safety rules around the model

Code, not the model, makes these calls:
- **Privilege** comes from the counsel list (names and email domains). A counsel email forwarded to anyone else is held for the attorney.
- **Evidence:** a "responsive" answer must quote the email word for word; if the quote isn't in the email, the email goes to the attorney.
- **Contradictions:** "not responsive" with request numbers or a hot flag is treated as unsure and goes to the attorney.
- **Keyword safety net:** if the model says "not responsive" but the email names two or more checklist key terms, or one in its subject line, it goes to the attorney.
- **Time limit:** each on-device answer has 20 seconds and a length-capped answer format; after one stricter retry (15 seconds), the email goes to the attorney instead of stalling the run.
- **Spot-check:** when a run finishes, a random 10% of the not-responsive pile goes to the attorney.

## Cloud cost and limits

The protocol step and the cloud fallback for the sample run on the paid tier of the Gemini Developer API, where prompts and responses are not used to improve Google's products. Spending is bounded by a prepaid credit balance with auto-reload off (calls stop at $0), a per-user quota of 60 requests a minute on the Firebase AI Logic API, and a courtesy limit of 400 cloud calls per browser tab. When the cloud refuses a call (no credit, rate limit, App Check), the run pauses with a plain message instead of failing silently; the results screen shows the tab's cloud token use.

## The sample case

`public/sample/` holds a fictional matter, *Reyes v. Quillfield Distribution*: 200 invented emails and an answer key we wrote for them (each label set when the email was written, not by independent reviewers). All people, companies and domains are invented (`.example` is a reserved domain). Regenerate with `node scripts/gen-sample.mjs`.

## What it is not

Sealroom produces drafts for a lawyer to check. It does not give legal advice, decide what is produced, or replace attorney review; exports require an attorney's sign-off. Attachments are flagged for a person, not read.

## License

Apache-2.0. See `LICENSE`.
