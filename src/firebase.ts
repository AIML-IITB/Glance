// Firebase setup: App Check, anonymous Auth, Remote Config, Firestore, and the two Firebase AI Logic models.
import { initializeApp, type FirebaseApp } from 'firebase/app';
import { initializeAppCheck, ReCaptchaEnterpriseProvider, CustomProvider } from 'firebase/app-check';
import { getAuth, signInAnonymously } from 'firebase/auth';
import { getFirestore, type Firestore } from 'firebase/firestore';
import { getRemoteConfig, fetchAndActivate, getValue, type RemoteConfig } from 'firebase/remote-config';
import {
  getAI, getGenerativeModel, GoogleAIBackend, InferenceMode, type AI, type GenerativeModel,
} from 'firebase/ai';
import { firebaseConfig, appCheckDebugToken, recaptchaSiteKey } from './config';

export interface GlanceSettings {
  /** Cloud model that looks at frames (Scene Map / Scene Update). */
  sceneModel: string;
  /** Cloud model used for guide replies only when Nano is unavailable. */
  guideCloudModel: string;
  /** Below this top retrieval score, code takes a new look. */
  lowScoreThreshold: number;
  /** Cap on cloud looks per session. */
  maxLooks: number;
}

export const DEFAULT_SETTINGS: GlanceSettings = {
  sceneModel: 'gemini-3.5-flash-lite',
  guideCloudModel: 'gemini-3.5-flash-lite',
  lowScoreThreshold: 0.3,
  maxLooks: 6,
};

export interface GlanceFirebase {
  app: FirebaseApp;
  ai: AI;
  db: Firestore;
  settings: GlanceSettings;
  /** ONLY_IN_CLOUD, image in, JSON out. Used for looks only. */
  sceneModel(responseJsonSchema: Record<string, unknown>): GenerativeModel;
  /**
   * PREFER_ON_DEVICE: Gemini Nano answers every turn; if Nano is unavailable the cloud answers instead and
   * response.inferenceSource says 'in_cloud' (shown as a badge). Nothing private is in a guide prompt.
   */
  guideModel(responseJsonSchema: Record<string, unknown>): GenerativeModel;
  /** ONLY_IN_CLOUD guide replies, for cloud mode (the user chose to ask the cloud). */
  cloudGuideModel(responseJsonSchema: Record<string, unknown>): GenerativeModel;
}

let instance: Promise<GlanceFirebase> | null = null;

export function initFirebase(): Promise<GlanceFirebase> {
  instance ??= init();
  return instance;
}

function withTimeout<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  return Promise.race([
    p,
    new Promise<T>((_, reject) => setTimeout(() => reject(new Error(`${what} timed out after ${ms / 1000}s`)), ms)),
  ]);
}

async function init(): Promise<GlanceFirebase> {
  if (!firebaseConfig.apiKey || firebaseConfig.apiKey.startsWith('YOUR_')) {
    throw new Error('Firebase is not configured yet: src/config.ts still has placeholder values.');
  }
  // Dev builds (localhost) use the App Check debug token. Production builds drop this branch and the token.
  if (__DEV__ && appCheckDebugToken && !appCheckDebugToken.startsWith('YOUR_')) {
    (self as unknown as { FIREBASE_APPCHECK_DEBUG_TOKEN?: string }).FIREBASE_APPCHECK_DEBUG_TOKEN = appCheckDebugToken;
  }

  const app = initializeApp(firebaseConfig);
  initializeAppCheck(app, {
    provider: recaptchaSiteKey
      ? new ReCaptchaEnterpriseProvider(recaptchaSiteKey)
      : new CustomProvider({ getToken: () => Promise.reject(new Error('No reCAPTCHA site key: App Check runs on the debug token only.')) }),
    isTokenAutoRefreshEnabled: true,
  });

  await withTimeout(signInAnonymously(getAuth(app)), 8000, 'Anonymous sign-in')
    .catch((err) => console.warn('Glance: anonymous sign-in failed', err));

  const settings = await loadSettings(getRemoteConfig(app));
  const ai = getAI(app, { backend: new GoogleAIBackend() });
  const db = getFirestore(app);

  const sceneModel = (responseJsonSchema: Record<string, unknown>) => getGenerativeModel(ai, {
    mode: InferenceMode.ONLY_IN_CLOUD,
    inCloudParams: {
      model: settings.sceneModel,
      generationConfig: { temperature: 0.2, responseMimeType: 'application/json', responseJsonSchema },
    },
  });

  const guideModel = (responseJsonSchema: Record<string, unknown>) => getGenerativeModel(ai, {
    mode: InferenceMode.PREFER_ON_DEVICE,
    onDeviceParams: {
      createOptions: {
        expectedInputs: [{ type: 'text', languages: ['en'] }],
        expectedOutputs: [{ type: 'text', languages: ['en'] }],
      },
      promptOptions: { responseConstraint: responseJsonSchema },
    },
    inCloudParams: {
      model: settings.guideCloudModel,
      generationConfig: { temperature: 0.3, responseMimeType: 'application/json', responseJsonSchema },
    },
  });

  const cloudGuideModel = (responseJsonSchema: Record<string, unknown>) => getGenerativeModel(ai, {
    mode: InferenceMode.ONLY_IN_CLOUD,
    inCloudParams: {
      model: settings.guideCloudModel,
      generationConfig: { temperature: 0.3, responseMimeType: 'application/json', responseJsonSchema },
    },
  });

  return { app, ai, db, settings, sceneModel, guideModel, cloudGuideModel };
}

async function loadSettings(rc: RemoteConfig): Promise<GlanceSettings> {
  rc.settings.minimumFetchIntervalMillis = 10 * 60 * 1000;
  rc.settings.fetchTimeoutMillis = 6000;
  rc.defaultConfig = {
    scene_model: DEFAULT_SETTINGS.sceneModel,
    guide_cloud_model: DEFAULT_SETTINGS.guideCloudModel,
    low_score_threshold: DEFAULT_SETTINGS.lowScoreThreshold,
    max_looks: DEFAULT_SETTINGS.maxLooks,
  };
  try {
    await withTimeout(fetchAndActivate(rc), 8000, 'Remote Config fetch');
  } catch (err) {
    console.warn('Glance: Remote Config fetch failed, using defaults', err);
  }
  return {
    sceneModel: getValue(rc, 'scene_model').asString() || DEFAULT_SETTINGS.sceneModel,
    guideCloudModel: getValue(rc, 'guide_cloud_model').asString() || DEFAULT_SETTINGS.guideCloudModel,
    lowScoreThreshold: getValue(rc, 'low_score_threshold').asNumber() || DEFAULT_SETTINGS.lowScoreThreshold,
    maxLooks: getValue(rc, 'max_looks').asNumber() || DEFAULT_SETTINGS.maxLooks,
  };
}

export type NanoStatus = 'available' | 'downloadable' | 'downloading' | 'unavailable' | 'no-api';

/** Checks Chrome's built-in model directly (the same API Firebase AI Logic uses on-device). */
export async function nanoStatus(): Promise<NanoStatus> {
  const LM = (globalThis as unknown as { LanguageModel?: { availability(o?: object): Promise<string> } }).LanguageModel;
  if (!LM) return 'no-api';
  try {
    const a = await LM.availability({
      expectedInputs: [{ type: 'text', languages: ['en'] }],
      expectedOutputs: [{ type: 'text', languages: ['en'] }],
    });
    return (['available', 'downloadable', 'downloading', 'unavailable'].includes(a) ? a : 'unavailable') as NanoStatus;
  } catch {
    return 'unavailable';
  }
}
