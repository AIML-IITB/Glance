// Copy to src/config.ts and fill in. src/config.ts is git-ignored: never commit it.
export const firebaseConfig = {
  apiKey: 'YOUR_API_KEY',
  authDomain: 'YOUR_PROJECT.firebaseapp.com',
  projectId: 'YOUR_PROJECT',
  storageBucket: 'YOUR_PROJECT.firebasestorage.app',
  messagingSenderId: 'YOUR_SENDER_ID',
  appId: 'YOUR_APP_ID',
};
// App Check debug token for localhost (Firebase console → App Check → Manage debug tokens). Never shipped in a production build.
export const appCheckDebugToken = 'YOUR_DEBUG_TOKEN';
// reCAPTCHA Enterprise (Fraud Defense) site key for the hosted site, score-based, from the same Google Cloud project. Empty = debug token only.
export const recaptchaSiteKey = '';
