# Firebase console walkthrough for Imron (Sealroom)

About 30 minutes. Do it on the laptop you'll film on, in Chrome, signed in with the Google account that owns the project (the project-owner account, for every step). Project ID: `sealroom-a2a24`. Verified against the live Firebase and Gemini API docs on 29 Nov 2026 (AI Logic get-started, AI Logic pricing and quotas, App Check reCAPTCHA Enterprise provider, App Check debug provider, Gemini API billing and terms). If a screen looks different, send me a screenshot. Don't guess.

**Send back to me when done (all of these are safe to share):**
1. The `firebaseConfig` object from step 2 (it's a public identifier and lives in the app's source).
2. The reCAPTCHA Enterprise **site key** from step 4 (also public).
3. A screenshot of Security → App Check → APIs showing Firebase AI Logic **Enforced**.
4. Your Chrome version and the result of step 7's availability check.
5. A screenshot of the Google AI Studio project row showing the paid tier (step 8b), and of the quota table after the edit (step 8d).

**Never send, paste into chat, commit or show on video:** the App Check **debug token** (step 5), any API key a screen shows you, any service-account JSON, billing or card details, and the project-owner account's email address.

---

## 1. Create the project (done)
Project name **Sealroom**, project ID `sealroom-a2a24`. Google Analytics, Gemini in Firebase and the Google Developer Program are off. Nothing to do here.

## 2. Register the web app
1. On the project overview, click the **Web** icon (`</>`) → **Add app**.
2. App nickname: `sealroom-web`. Tick **Also set up Firebase Hosting for this app**.
3. **Register app** → copy the `firebaseConfig = { … }` block → send it to me → **Continue to console**.

## 3. Turn on Firebase AI Logic (Gemini Developer API)
1. Left menu: **AI Services → AI Logic** → **Get started**.
2. Follow the guided workflow. When it asks for the Gemini API provider, choose **Gemini Developer API**. The app's code is built for this provider, so don't pick the other option.
3. If it asks you to register a web app, pick `sealroom-web` from step 2.
4. The workflow **enforces App Check for AI Logic automatically**. Check it: **Security → App Check → APIs** → the **Firebase AI Logic** row must say **Enforced**. If it says "Unenforced", click it and enforce. Screenshot it for me.

## 4. App Check with reCAPTCHA Enterprise
**4a. Create the key (Google Cloud console, same project)**
1. Open https://console.cloud.google.com → top bar project picker → select `sealroom-a2a24`.
2. Search **reCAPTCHA** (the page may be called **Fraud Defense**). If asked, **Enable** the reCAPTCHA Enterprise API.
3. **Create key** → type **Web** (website).
4. Domains: add `sealroom-a2a24.web.app` and `sealroom-a2a24.firebaseapp.com`. **Do not add `localhost`.** That would let anyone run the app from their own machine; local testing uses the debug token instead.
5. Leave **Use checkbox challenge** **unticked** → **Create key** → copy the **site key (ID)** → send it to me.

**4b. Register it in Firebase**
1. Firebase console → **Security → App Check → Apps** tab → find `sealroom-web` → **reCAPTCHA Enterprise**.
2. Paste the site key. Token time-to-live: keep the default (1 hour). Risk threshold: keep **0.5**. → **Save**.

## 5. Debug token for localhost (after I push the code)
1. On your laptop: `git clone <repo>` → `npm ci` → `npm run dev` → open the printed `http://localhost:5173` in Chrome.
2. Open DevTools (F12) → **Console**. Find the line starting with **`AppCheck debug token:`** and copy the token.
3. Firebase console → **Security → App Check → Apps** → on `sealroom-web`, click the **⋮** menu → **Manage debug tokens** → **Add debug token** → name it `imron-laptop` → paste → **Save**.
4. Reload the app. AI calls now work on localhost.
- The token is like a password for unverified devices. Keep it out of code, chat, GitHub, screenshots and the video. If it leaks, delete it in **Manage debug tokens** and make a new one.
- Each teammate who runs the app locally registers their own token the same way.
- The debug flag only exists in development builds; the deployed site uses reCAPTCHA Enterprise.

## 6. Hosting (deploy)
Nothing more to click in the console (step 2 set Hosting up). To deploy from your laptop:
1. `npm install -g firebase-tools` → `firebase login` (opens a browser; use the project-owner account).
2. In the repo folder: `npm run build` → `firebase deploy --only hosting`.
3. The site goes live at `https://sealroom-a2a24.web.app`. Send me the URL.
(If you'd rather I deploy: connect the repo folder in the Claude desktop app so I can run these commands on your laptop. You still do the `firebase login` click yourself.)

## 7. Chrome: on-device model
1. `chrome://settings/help` → update to the latest stable Chrome (the Prompt API for the web is in Chrome 148+; Firebase hybrid needs 139+). Relaunch.
2. `chrome://flags` → search and set to **Enabled**:
   - **Gemma 4 for Built-in AI** (the hackathon FAQ names this flag; if your Chrome doesn't show it, skip it). On our filming laptop it did not change the model: Chrome kept running Gemini Nano (`nano_v3`), and the app requests no other model. If you stay on Gemini Nano, set this flag back to **Default** before filming so the model can't switch mid-recording.
   - `#optimization-guide-on-device-model`
   - `#prompt-api-for-gemini-nano-multimodal-input` (the Firebase hybrid docs list this one)
   → **Relaunch**.
3. Make sure the disk holding your Chrome profile has **at least 22 GB free**, and stays above 10 GB afterwards, or Chrome deletes the model. Use an unmetered connection (home Wi-Fi, not a phone hotspot).
4. Open `chrome://on-device-internals` → check the model status, version and size.
5. DevTools console on any page: `await LanguageModel.availability({ languages: ["en"] })`
   - `"available"`: ready.
   - `"downloadable"` / `"downloading"`: open our app and click **Prepare on-device model** (the download must start from a click); it can take several minutes.
   - `"unavailable"`: hardware or flags. Send me the output of `chrome://on-device-internals` and your laptop's RAM/GPU.
6. **For the "Nano unavailable" video shot:** set the flags above to **Disabled**, relaunch, and confirm `availability()` returns `"unavailable"`. Film, then re-enable and relaunch.
- Managed laptops (school/work) can block the model by policy. Use a personal laptop.

## 8. Paid tier for the Gemini API, budget alert and quota cap
Why: we are in the EU, and the Gemini API terms allow only the paid tier when an app is offered to users in the EEA, Switzerland or the UK. The project is on Blaze, but its billing account is a Google Cloud free trial, and a free-trial account is not eligible for the Gemini API paid tier. The $300 trial credit also cannot pay for Gemini API usage.

**8a. Turn the trial into a full billing account**
1. Open https://console.cloud.google.com/billing → open the billing account that `sealroom-a2a24` is linked to (its **Account management** page lists the linked projects; check that `sealroom-a2a24` is there).
2. On the billing **Overview**, click **Activate** / **Activate full account** in the free-trial banner → confirm.
   - **Imron clicks the final confirm himself.** It switches the card on file to pay-as-you-go.
   - If the button isn't there for this account, sign in as the account that created the billing account and click it there.
   - Any trial credit left stays for other Google Cloud services. Gemini API usage is charged to the card.

**8b. Put the project on the paid tier in Google AI Studio**
1. Open https://aistudio.google.com (project-owner account) → **Projects** → **Import projects** → tick `sealroom-a2a24` → **Import**.
2. Read the project row's tier. If it shows **Prepay required** or **No credits**: open the project's billing and click **Buy credits** (minimum $5). The person who owns the payments profile must do this; if that is a different Google account, add it to the project in IAM first.
   - **Imron enters and confirms the payment himself. A browser agent stops at this screen.**
   - If the screen offers automatic top-up or auto-reload, leave it **off**, and tell me what the screen says about what happens when the balance runs out.
3. Wait about 10 minutes and reload. The row should show a paid tier (Tier 1). Screenshot the row for me.

**8c. Budget alert (already done)**
$5/month, scoped to `sealroom-a2a24`, emails at 50% / 90% / 100%. Keep it. A budget **alerts** but does not **stop** spending. If an alert fires, tell me and we'll check usage.

**8d. Quota cap**
1. Open https://console.cloud.google.com → project picker → `sealroom-a2a24` → **APIs & Services → Enabled APIs & services** → click **Firebase AI Logic API** (`firebasevertexai.googleapis.com`) → **Manage** (if you land on the API page instead).
2. Open the **Quotas & System Limits** tab.
3. Use the filter tool (don't paste text): filter by **Name** for **Generate content requests per minute per project per user per region**; the default is 100. Tick the checkbox of every row it shows (one per region, 43 rows). Leave the separate **(default)** row alone: it doesn't apply to Firebase AI Logic.
4. Click **Edit** above the table (older consoles: **⋮** at the end of the row → **Edit quota**) → **New value: 60** → **Done** → **Submit request** → confirm the extra prompt about lowering a quota by more than 10%.
5. Screenshot the table after the change.
- What this does: no single app user can send more than 60 AI requests a minute. It stops one visitor hammering the API. It does **not** cap total spend. The budget alert warns us, and the app itself stops a browser tab after 400 cloud calls (a courtesy limit: a new tab starts a new count).
- Why 60 and not lower: a judge without the on-device model runs the 200-email sample through the cloud, and at 20 a minute that takes over 10 minutes.
- Leave the Gemini Developer API's own per-model limits as they are.

Tell me when 8a and 8b are done, so I switch the app's notice from "free tier" to "paid tier".

## 9. Devpost (only you can do these)
- Make sure every teammate has **accepted the Devpost project invitation**.
- **Start the Devpost submission now and press Submit early**, even with placeholders. The organisers' update says a saved draft does **not** count as submitted, and you can keep editing after submitting until the deadline. Final version by **Mon 20:00 Budapest** (hard deadline 23:00).
