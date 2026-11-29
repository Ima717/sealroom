// Public identifiers for the Firebase web app (project sealroom-a2a24). To run your own copy, replace them with your project's values
// (Firebase console → Project settings → Your apps → sealroom-web → SDK setup and configuration).
// These are not secrets: they identify the project and are shipped to every browser.
export const firebaseConfig = {
  apiKey: 'AIzaSyDEVyJtlWsn9Mcx2Rpol2EIxkcXeACluY4',
  authDomain: 'sealroom-a2a24.firebaseapp.com',
  projectId: 'sealroom-a2a24',
  storageBucket: 'sealroom-a2a24.firebasestorage.app',
  messagingSenderId: '629031459227',
  appId: '1:629031459227:web:b3904c2c258705561ae93e',
};

// reCAPTCHA Enterprise site key (Google Cloud console → reCAPTCHA → your web key). Public.
export const recaptchaEnterpriseSiteKey = '6Ld05jcuAAAAAASITKhzeZbhxFxEeB7UWKAd2dDb';

// 'free' or 'paid': which Gemini Developer API tier the project is on. Only changes the notice shown before any cloud call.
// Set to 'paid' once the project shows a paid tier in Google AI Studio.
export const TIER: 'free' | 'paid' = 'paid'; // Tier 1 in Google AI Studio since 29 Nov 2026
