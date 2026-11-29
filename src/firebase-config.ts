// Public identifiers for the Firebase web app. Replace with your project's values
// (Firebase console → Project settings → Your apps → privy-web → SDK setup and configuration).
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

// 'free' (Spark) or 'paid' (Blaze). Only changes the notice shown before any cloud call.
export const TIER: 'free' | 'paid' = 'free';
