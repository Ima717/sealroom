// Firebase initialisation: app, App Check, AI Logic.
// firebaseConfig and the reCAPTCHA Enterprise site key are public identifiers (safe in source).
// The App Check debug token is NEVER in source: in dev builds the SDK prints one to the console,
// and you register it in the Firebase console (see docs/firebase-setup.md, step 5).
import { initializeApp } from 'firebase/app';
import { initializeAppCheck, ReCaptchaEnterpriseProvider } from 'firebase/app-check';
import { getAI, GoogleAIBackend } from 'firebase/ai';
import { firebaseConfig, recaptchaEnterpriseSiteKey } from '../firebase-config';

declare global {
  // eslint-disable-next-line no-var
  var FIREBASE_APPCHECK_DEBUG_TOKEN: boolean | string | undefined;
}

// Diagnostics: name uncaught promise rejections (the browser console otherwise shows only "Object").
if (typeof window !== 'undefined') {
  window.addEventListener('unhandledrejection', (e) => {
    const r = e.reason as { name?: string; code?: string; message?: string } | null | undefined;
    console.warn('[Sealroom] Unhandled rejection:', r?.code ?? r?.name ?? typeof r, '-', r?.message ?? JSON.stringify(r));
  });
}

export const app = initializeApp(firebaseConfig);

if (import.meta.env.DEV) {
  // Dev only: ask the SDK to generate a debug token and print it to the console.
  self.FIREBASE_APPCHECK_DEBUG_TOKEN = true;
}

export const appCheck = initializeAppCheck(app, {
  provider: new ReCaptchaEnterpriseProvider(recaptchaEnterpriseSiteKey),
  isTokenAutoRefreshEnabled: true,
});

export const ai = getAI(app, { backend: new GoogleAIBackend() });
