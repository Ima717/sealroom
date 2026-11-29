# Firebase console walkthrough for Imron (Privy)

About 20 minutes. Do it on the laptop you'll film on, in Chrome, signed in with the Google account that will own the project. Verified against the live Firebase docs on 29 Nov 2026 (AI Logic get-started, App Check reCAPTCHA Enterprise provider, App Check debug provider). If a screen looks different, send me a screenshot. Don't guess.

**Send back to me when done (all of these are safe to share):**
1. The `firebaseConfig` object from step 2 (it's a public identifier and lives in the app's source).
2. The project ID.
3. The reCAPTCHA Enterprise **site key** from step 4 (also public).
4. A screenshot of Security → App Check → APIs showing Firebase AI Logic **Enforced**.
5. Your Chrome version and the result of step 7's availability check.

**Never send, paste into chat, commit or show on video:** the App Check **debug token** (step 5), any service-account JSON, billing details.

---

## 1. Create the project
1. Open https://console.firebase.google.com → **Create a project**.
2. Name: `privy-hybrid` (any name works; note the project ID it generates).
3. Google Analytics: **not needed**, so turn it off. → **Create project** → **Continue**.

## 2. Register the web app
1. On the project overview, click the **Web** icon (`</>`) → **Add app**.
2. App nickname: `privy-web`. Tick **Also set up Firebase Hosting for this app**.
3. **Register app** → copy the `firebaseConfig = { … }` block → send it to me → **Continue to console**.

## 3. Turn on Firebase AI Logic (Gemini Developer API)
1. Left menu: **AI Services → AI Logic** → **Get started**.
2. Follow the guided workflow. When it asks for the Gemini API provider, choose **Gemini Developer API** (no-cost start; the other option needs billing).
3. If it asks you to register a web app, pick `privy-web` from step 2.
4. The workflow **enforces App Check for AI Logic automatically**. Check it: **Security → App Check → APIs** → the **Firebase AI Logic** row must say **Enforced**. If it says "Unenforced", click it and enforce. Screenshot it for me.

## 4. App Check with reCAPTCHA Enterprise
**4a. Create the key (Google Cloud console, same project)**
1. Open https://console.cloud.google.com → top bar project picker → select `privy-hybrid`.
2. Search **reCAPTCHA** (the page may be called **Fraud Defense**). If asked, **Enable** the reCAPTCHA Enterprise API.
3. **Create key** → type **Web** (website).
4. Domains: add `privy-hybrid.web.app` and `privy-hybrid.firebaseapp.com` (use your real project ID). **Do not add `localhost`.** That would let anyone run the app from their own machine; local testing uses the debug token instead.
5. Leave **Use checkbox challenge** **unticked** → **Create key** → copy the **site key (ID)** → send it to me.

**4b. Register it in Firebase**
1. Firebase console → **Security → App Check → Apps** tab → find `privy-web` → **reCAPTCHA Enterprise**.
2. Paste the site key. Token time-to-live: keep the default (1 hour). Risk threshold: keep **0.5** (on the free Spark plan only 0.1/0.3/0.5/0.7/0.9 are allowed). → **Save**.

## 5. Debug token for localhost (after I push the code)
1. On your laptop: `git clone <repo>` → `npm ci` → `npm run dev` → open the printed `http://localhost:5173` in Chrome.
2. Open DevTools (F12) → **Console**. Find the line starting with **`AppCheck debug token:`** and copy the token.
3. Firebase console → **Security → App Check → Apps** → on `privy-web`, click the **⋮** menu → **Manage debug tokens** → **Add debug token** → name it `imron-laptop` → paste → **Save**.
4. Reload the app. AI calls now work on localhost.
- The token is like a password for unverified devices. Keep it out of code, chat, GitHub, screenshots and the video. If it leaks, delete it in **Manage debug tokens** and make a new one.
- Each teammate who runs the app locally registers their own token the same way.
- The debug flag only exists in development builds; the deployed site uses reCAPTCHA Enterprise.

## 6. Hosting (deploy)
Nothing more to click in the console (step 2 set Hosting up). To deploy from your laptop:
1. `npm install -g firebase-tools` → `firebase login` (opens a browser; use the same Google account).
2. In the repo folder: `npm run build` → `firebase deploy --only hosting`.
3. The site goes live at `https://privy-hybrid.web.app`. Send me the URL.
(If you'd rather I deploy: connect the repo folder in the Claude desktop app so I can run these commands on your laptop. You still do the `firebase login` click yourself.)

## 7. Chrome: on-device model
1. `chrome://settings/help` → update to the latest stable Chrome (the Prompt API for the web is in Chrome 148+; Firebase hybrid needs 139+). Relaunch.
2. `chrome://flags` → search and set to **Enabled**:
   - **Gemma 4 for Built-in AI** (the hackathon FAQ names this flag for "Gemini Nano 4"; if your Chrome doesn't show it, skip it).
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

## 8. Optional: Blaze (paid) plan with a budget alert
Only if you decide to (recommended; see SPEC §5). Expected cost for our usage: cents.
1. Firebase console → ⚙ **Project settings → Usage and billing → Details & settings → Modify plan → Blaze** → create or link a Cloud Billing account (card).
2. Google Cloud console → **Billing → Budgets & alerts → Create budget**: scope `privy-hybrid`, amount **€1**, alerts at 50% / 90% / 100% → **Finish**.
- A budget **alerts** but does not **cap** spending. If an alert ever fires, tell me and we'll check usage.
- Tell me when it's on, so I switch the app's tier notice from "free tier" to "paid tier".

## 9. Devpost (only you can do these)
- Make sure every teammate has **accepted the Devpost project invitation**.
- **Start the Devpost submission now and press Submit early**, even with placeholders. The organisers' update says a saved draft does **not** count as submitted, and you can keep editing after submitting until the deadline. Final version by **Mon 20:00 Budapest** (hard deadline 23:00).
