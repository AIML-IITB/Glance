// Node helper for evaluation scripts: Firebase app + a cloud GenerativeModel, with App Check.
// The App Check JS SDK is browser-only (it waits on browser storage under Node), so here the debug
// token is exchanged over REST and the resulting App Check token is attached to AI Logic requests.
// The extension itself uses src/firebase.ts with the normal App Check SDK.
import { initializeApp } from 'firebase/app';
import { getAI, getGenerativeModel, GoogleAIBackend, InferenceMode } from 'firebase/ai';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

export function readConfig() {
  // Resolved from the project root (run scripts from there); import.meta.url isn't a file: URL under vitest+jsdom.
  const src = readFileSync(join(process.cwd(), 'src', 'config.ts'), 'utf8');
  const firebaseConfig = Function(`return (${src.match(/firebaseConfig = (\{[\s\S]*?\});/)[1]})`)();
  const debugToken = src.match(/appCheckDebugToken = '([^']*)'/)?.[1] ?? '';
  if (!debugToken || debugToken.startsWith('YOUR_')) throw new Error('src/config.ts has no App Check debug token');
  return { firebaseConfig, debugToken };
}

async function exchangeDebugToken({ projectId, appId, apiKey }, debugToken) {
  const url = `https://firebaseappcheck.googleapis.com/v1/projects/${projectId}/apps/${appId}:exchangeDebugToken?key=${apiKey}`;
  const res = await fetch(url, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ debugToken }), signal: AbortSignal.timeout(20000),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok || !body.token) throw new Error(`App Check debug token exchange failed: ${res.status} ${JSON.stringify(body).slice(0, 300)}`);
  return body.token;
}

let patched = false;

export async function loadCloudModel(modelName, generationConfig = { temperature: 0.2 }) {
  const { firebaseConfig, debugToken } = readConfig();
  const appCheckToken = await exchangeDebugToken(firebaseConfig, debugToken);
  if (!patched) {
    const realFetch = globalThis.fetch;
    globalThis.fetch = (input, init = {}) => {
      const url = typeof input === 'string' ? input : input.url;
      if (url.includes('firebasevertexai.googleapis.com')) {
        const headers = new Headers(init.headers);
        headers.set('X-Firebase-AppCheck', appCheckToken);
        init = { ...init, headers, signal: init.signal ?? AbortSignal.timeout(90000) };
      }
      return realFetch(input, init).catch((err) => {
        if (process.env.DEBUG_FETCH) console.error('[fetch error]', err?.message, '| cause:', err?.cause?.code, err?.cause?.message, '| body bytes:', typeof init.body === 'string' ? init.body.length : '?');
        throw err;
      });
    };
    patched = true;
  }
  const app = initializeApp(firebaseConfig);
  const ai = getAI(app, { backend: new GoogleAIBackend() });
  const model = getGenerativeModel(ai, { mode: InferenceMode.ONLY_IN_CLOUD, inCloudParams: { model: modelName, generationConfig } });
  return { app, model };
}
