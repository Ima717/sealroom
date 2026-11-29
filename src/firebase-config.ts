// Public identifiers for the Firebase web app. Replace with your project's values
// (Firebase console → Project settings → Your apps → sealroom-web → SDK setup and configuration).
// These are not secrets: they identify the project and are shipped to every browser.
export const firebaseConfig = {
  apiKey: 'REPLACE_ME',
  authDomain: 'REPLACE_ME.firebaseapp.com',
  projectId: 'REPLACE_ME',
  storageBucket: 'REPLACE_ME.firebasestorage.app',
  messagingSenderId: 'REPLACE_ME',
  appId: 'REPLACE_ME',
};

// reCAPTCHA Enterprise site key (Google Cloud console → reCAPTCHA → your web key). Public.
export const recaptchaEnterpriseSiteKey = 'REPLACE_ME';

// 'free' or 'paid': which Gemini Developer API tier the project is on. Only changes the notice shown before any cloud call.
// Set to 'paid' once the project shows a paid tier in Google AI Studio.
export const TIER: 'free' | 'paid' = 'free';
