// Glance entry: Firebase, models and devices, then the UI.
import { Capacitor } from '@capacitor/core';
import { createCamera } from './camera';
import type { Camera, Embedder, ModelLike, Retriever } from './contracts';
import { initFirebase } from './firebase';
import { guide } from './guide/guide';
import { GUIDE_SCHEMA } from './guide/schema';
import { createSession } from './guide/session';
import { shouldLook } from './guide/shouldLook';
import { chunkScene } from './rag/chunk';
import { createEmbedder } from './rag/embedder';
import { createRetriever } from './rag/retriever';
import { findParts, firstLook, locate, lookAgain } from './scene/look';
import { mergeUpdate } from './scene/merge';
import { LOCATE_SCHEMA, PARTS_SCHEMA, SCENE_MAP_SCHEMA, SCENE_UPDATE_SCHEMA } from './scene/schema';
import type { FirstLookFn, GuideFn, LookAgainFn } from './contracts';
import { requestPhoto, sessionUpdated, startApp } from './ui/app';
import { Bus, Frames, stepSpeed, type Ctx } from './ui/ctx';
import { Meter, metered } from './ui/meter';
import { getAuth } from 'firebase/auth';
import { createCloudStore, createDeviceStore, latestEverywhere, removeEverywhere, saveEverywhere, type SavedSession, type SessionStore } from './store';
import type { GlanceSession } from './guide/session';
import { esc } from './ui/dom';
import { SpeechRecognition } from '@capacitor-community/speech-recognition';
import { createListener } from './voice/listener';
import { createNativeListener, type SpeechPlugin } from './voice/native-listener';
import { TextToSpeech } from '@capacitor-community/text-to-speech';
import { createNativeSpeaker, type TtsPlugin } from './voice/native-speaker';
import { createKokoroSpeaker } from './voice/kokoro';

const root = document.getElementById('app')!;

function fail(title: string, detail: string) {
  root.innerHTML = `<section class="setup"><h1>${esc(title)}</h1><p>${esc(detail)}</p>
    <button class="primary" type="button" onclick="location.reload()">Try again</button></section>`;
}

async function boot() {
  const fb = await initFirebase();
  const bus = new Bus();
  const frames = new Frames();
  const device = createCamera();
  // Android app: Android's own text-to-speech (instant, on device). Kokoro is too slow on a phone's CPU.
  const speaker = Capacitor.isNativePlatform()
    ? createNativeSpeaker(TextToSpeech as unknown as TtsPlugin)
    : createKokoroSpeaker();
  // The voice model (~80 MB, cached after the first visit) loads while the user takes the first photo.
  speaker.load().catch((e) => console.error('Glance: Kokoro voice failed to load', e));
  // Dev only: try the voice from the console, e.g. glanceSay('Step one. Unplug the kettle.')
  if (__DEV__) (window as unknown as { glanceSay: (t: string) => Promise<void> }).glanceSay = (t) => speaker.say(t);
  // Android's WebView has no Web Speech API: inside the Android app, use Android's speech recogniser instead.
  const listener = Capacitor.isNativePlatform()
    ? createNativeListener(SpeechRecognition as unknown as SpeechPlugin)
    : createListener();

  // Models. Each look gets the model with its own JSON schema.
  // Our parts ({ text } / { inlineData }) have no `type` field; the SDK adds it at runtime (assignPartType),
  // so the GenerativeModel is used through the narrower ModelLike contract.
  // Every model call goes through the hybrid savings meter (src/ui/meter.ts): real token counts for cloud calls,
  // on-device guide replies counted as local. Boxes calls (find parts, locate) re-use a photo already sent: they
  // count as cloud calls but not as photos.
  const meter = new Meter();
  const asModel = (m: unknown) => m as ModelLike;
  const sceneMapModel = metered(asModel(fb.sceneModel(SCENE_MAP_SCHEMA)), 'look', meter);
  const sceneUpdateModel = metered(asModel(fb.sceneModel(SCENE_UPDATE_SCHEMA)), 'look', meter);
  const partsModel = metered(asModel(fb.sceneModel(PARTS_SCHEMA)), 'locate', meter);
  const locateModel = metered(asModel(fb.sceneModel(LOCATE_SCHEMA)), 'locate', meter);
  const nanoModel = fb.guideModel(GUIDE_SCHEMA as unknown as Record<string, unknown>);
  const guideModel = metered(asModel(nanoModel), 'guide', meter);
  const cloudGuideModel = metered(asModel(fb.cloudGuideModel(GUIDE_SCHEMA as unknown as Record<string, unknown>)), 'guide', meter);
  // Dev only: inspect the meter from the console as glance.meter.
  if (__DEV__) (window as unknown as { glance: { meter: Meter } }).glance = { meter };

  // Saved sessions (text only, never photos): this browser, plus Firestore under the anonymous user when sign-in and
  // the rules (firestore.rules, not deployed yet) allow it. A failing store never blocks the other.
  const deviceStore = createDeviceStore();
  const stores = (): SessionStore[] => {
    const uid = getAuth(fb.app).currentUser?.uid;
    return uid ? [deviceStore, createCloudStore(fb.db, uid)] : [deviceStore];
  };
  let saveTimer: ReturnType<typeof setTimeout> | undefined;
  const scheduleSave = (session: GlanceSession) => {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(async () => {
      const s = session.state;
      if (!s.scene?.steps.length) return;
      const snap: SavedSession = {
        v: 1, id: s.id, goal: session.goal || s.scene.goal, scene: s.scene, currentStep: s.currentStep,
        turns: s.turns, looks: s.looks, startedAt: s.startedAt, updatedAt: Date.now(),
      };
      ctx.saved = { at: snap.updatedAt, ...(await saveEverywhere(stores(), snap)) };
    }, 1500);
  };

  // On-device retrieval (embeddings, BM25 if they can't load).
  const embedder: Embedder = createEmbedder();
  const baseRetriever = createRetriever(embedder);
  let prepared: Promise<void> | null = null;
  const prepareDevice = () => {
    prepared ??= Promise.race([
      embedder.init().catch((e) => console.warn('Glance: embeddings unavailable, using keyword search', e)),
      new Promise<void>((r) => setTimeout(r, 25000)),
    ]);
    return prepared;
  };

  // Gemini Nano download has to start from a user gesture.
  let nanoStarted = false;
  const initNano = () => {
    if (nanoStarted) return;
    nanoStarted = true;
    nanoModel.initializeDeviceModel().catch((e) => console.warn('Glance: on-device model not available, guide answers come from the cloud', e));
  };

  // Wrappers tell the UI what the models are doing and who will speak next.
  const retriever: Retriever = {
    index: (chunks) => baseRetriever.index(chunks),
    search: (q, k) => { bus.setPhase('search'); return baseRetriever.search(q, k); },
    get mode() { return baseRetriever.mode; },
  };
  const guideTracked: GuideFn = async (model, input) => {
    bus.setPhase('guide');
    try {
      const out = await guide(model, input);
      bus.aiWho = out.source === 'in_cloud' ? 'cloud' : 'device';
      return out;
    } finally {
      bus.setPhase('idle');
    }
  };
  const firstLookTracked: FirstLookFn = async (_m, frame, goal) => {
    bus.aiWho = 'cloud';
    bus.setPhase('look');
    try {
      return await firstLook(sceneMapModel, frame, goal);
    } finally {
      bus.setPhase('idle');
    }
  };
  const lookAgainTracked: LookAgainFn = async (_m, frame, ctx) => {
    bus.setPhase('look');
    try {
      const update = await lookAgain(sceneUpdateModel, frame, ctx);
      bus.aiWho = 'cloud';
      return update;
    } finally {
      bus.setPhase('idle');
    }
  };

  // The session's camera: the frame the user just took, or ask the user for one.
  const camera: Camera = {
    start: (v, o) => device.start(v, o),
    stop: () => device.stop(),
    capture: async () => frames.take() ?? (await requestPhoto()),
    get active() { return device.active; },
  };

  const maxLooks = Math.max(1, Math.min(12, fb.settings.maxLooks));
  const ctx: Ctx = {
    root, speaker, listener, camera: device, frames, bus, maxLooks, initNano, prepareDevice, photoMarks: null,
    meter, priceModel: fb.settings.sceneModel, saved: null,
    findResumable: () => latestEverywhere(stores()),
    dropSaved: (id) => removeEverywhere(stores(), id),
    findParts: (frame) => findParts(partsModel, frame),
    newSession: () => {
      meter.reset();
      ctx.saved = null;
      clearTimeout(saveTimer);
      const session: GlanceSession = createSession({
        camera,
        firstLook: firstLookTracked,
        lookAgain: lookAgainTracked,
        mergeUpdate,
        chunkScene,
        retriever,
        guide: guideTracked,
        shouldLook,
        sceneModel: sceneMapModel,
        guideModel,
        cloudGuideModel,
        speaker,
        settings: { lowScoreThreshold: fb.settings.lowScoreThreshold, maxLooks },
        onUpdate: () => { sessionUpdated(); scheduleSave(session); },
        voice: { slower: () => stepSpeed(speaker, -1), faster: () => stepSpeed(speaker, 1) },
        locate: (frame, items) => locate(locateModel, frame, items),
      });
      return session;
    },
  };

  root.replaceChildren();
  startApp(ctx);
  void prepareDevice();
}

boot().catch((e: Error) => {
  console.error(e);
  fail('Glance could not start', e.message);
});
