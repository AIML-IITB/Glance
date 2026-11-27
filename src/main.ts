// Glance app wiring: Firebase + camera + scene looks (cloud) + retrieval, guide and voice (device).
import { initFirebase, nanoStatus, type GlanceFirebase, type NanoStatus } from './firebase';
import { createCamera, frameFromFile } from './camera';
import { firstLook, locate, lookAgain } from './scene/look';
import { mergeUpdate } from './scene/merge';
import { LOCATE_SCHEMA, SCENE_MAP_SCHEMA, SCENE_UPDATE_SCHEMA } from './scene/schema';
import { chunkScene } from './rag/chunk';
import { createEmbedder } from './rag/embedder';
import { createRetriever } from './rag/retriever';
import { guide } from './guide/guide';
import { GUIDE_SCHEMA } from './guide/schema';
import { shouldLook } from './guide/shouldLook';
import { createSession, type GlanceSession } from './guide/session';
import { createListener } from './voice/listener';
import { createSpeaker } from './voice/speaker';
import type { Camera, GuideFn, ModelLike, Retriever } from './contracts';
import type { Frame, Session } from './types';
import { focusIds, renderChips, renderCounters, renderPhoto, renderSavings, renderScene, renderSteps, renderTranscript, type Chip } from './ui/render';
import { Meter, metered } from './ui/meter';
import { getAuth } from 'firebase/auth';
import { createCloudStore, createDeviceStore, latestEverywhere, removeEverywhere, saveEverywhere, type SavedSession, type SessionStore } from './store';

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const el = {
  chips: $('chips'),
  video: $<HTMLVideoElement>('video'),
  camEmpty: $('camEmpty'),
  camBtn: $<HTMLButtonElement>('camBtn'),
  photoBtn: $<HTMLButtonElement>('photoBtn'),
  photoInput: $<HTMLInputElement>('photoInput'),
  photoView: $<HTMLImageElement>('photoView'),
  camTools: $('camTools'),
  photoChangeBtn: $<HTMLButtonElement>('photoChangeBtn'),
  camOffBtn: $<HTMLButtonElement>('camOffBtn'),
  flash: $('flash'),
  camState: $('camState'),
  countdown: $('countdown'),
  offer: $('offer'),
  offerText: $('offerText'),
  offerTake: $<HTMLButtonElement>('offerTake'),
  offerSkip: $<HTMLButtonElement>('offerSkip'),
  goalForm: $<HTMLFormElement>('goalForm'),
  goal: $<HTMLInputElement>('goal'),
  startBtn: $<HTMLButtonElement>('startBtn'),
  counters: $('counters'),
  resume: $('resume'),
  resumeText: $('resumeText'),
  resumeBtn: $<HTMLButtonElement>('resumeBtn'),
  resumeDrop: $<HTMLButtonElement>('resumeDrop'),
  camrow: $('camrow'),
  shot: $('shot'),
  shotImg: $<HTMLImageElement>('shotImg'),
  shotMarks: $('shotMarks'),
  shotCap: $('shotCap'),
  savings: $('savings'),
  nanoBox: $('nanoBox'),
  nanoText: $('nanoText'),
  nanoBtn: $<HTMLButtonElement>('nanoBtn'),
  nanoProg: $<HTMLProgressElement>('nanoProg'),
  steps: $('steps'),
  scene: $('scene'),
  transcript: $('transcript'),
  interim: $('interim'),
  askForm: $<HTMLFormElement>('askForm'),
  askInput: $<HTMLInputElement>('askInput'),
  micBtn: $<HTMLButtonElement>('micBtn'),
  prevBtn: $<HTMLButtonElement>('prevBtn'),
  nextBtn: $<HTMLButtonElement>('nextBtn'),
  lookBtn: $<HTMLButtonElement>('lookBtn'),
};

// ---------- app state (UI only; the session owns the repair state) ----------
const ui = {
  firebase: 'starting' as 'starting' | 'ready' | 'failed',
  firebaseError: '',
  nano: 'no-api' as NanoStatus,
  embedProgress: -1,
  /** Where photos come from: the live camera, a photo the user picked, or nothing yet. */
  source: 'none' as 'none' | 'camera' | 'photo',
  busy: false,
  pending: null as string | null,
  listening: false,
  /** A saved session that can be resumed, offered until the user starts or resumes. */
  resumable: null as SavedSession | null,
  /** Result of the last save: where it landed. */
  saved: null as { at: number; device: boolean; cloud: boolean | null } | null,
};

let fb: GlanceFirebase | null = null;
let session: GlanceSession | null = null;
let retriever: Retriever | null = null;
const camera = createCamera();
const speaker = createSpeaker();
const listener = createListener();
const embedder = createEmbedder();
const meter = new Meter();
meter.onChange(() => render());
speaker.onSpeaking(() => render());
// Dev builds only (dropped from production): lets you inspect the meter from the console as `glance.meter`.
if (__DEV__) {
  (globalThis as unknown as { glance: unknown }).glance = {
    meter,
    get session() { return session; },
    /** Renders a photo with boxes without a camera or a cloud call (for checking the layout). */
    previewPhoto: (photo: Parameters<typeof renderPhoto>[1], focus: string[] = []) =>
      renderPhoto({ row: el.camrow, fig: el.shot, img: el.shotImg, marks: el.shotMarks, cap: el.shotCap }, photo, focus),
  };
}

// ---------- rendering ----------
function chips(): Chip[] {
  const c: Chip[] = [];
  c.push(ui.firebase === 'ready' ? { label: 'Firebase ready', tone: 'ok' }
    : ui.firebase === 'failed' ? { label: 'Firebase failed', tone: 'bad', title: ui.firebaseError }
    : { label: 'Starting Firebase…' });
  const nano: Record<NanoStatus, Chip> = {
    available: { label: 'Gemini Nano ready', tone: 'ok' },
    downloadable: { label: 'Nano not downloaded', tone: 'cloud', title: 'Guide replies use the cloud until you enable it' },
    downloading: { label: 'Nano downloading…', tone: 'cloud' },
    unavailable: { label: 'Nano unavailable: cloud guide', tone: 'bad' },
    'no-api': { label: 'No Nano in this browser: cloud guide', tone: 'bad', title: 'Needs Chrome 138+ on supported hardware' },
  };
  c.push(nano[ui.nano]);
  if (ui.embedProgress >= 0 && ui.embedProgress < 1) c.push({ label: `Loading search model ${Math.round(ui.embedProgress * 100)}%` });
  else if (retriever && session?.state.scene) {
    c.push(retriever.mode === 'embeddings' ? { label: 'Search: on-device embeddings', tone: 'ok' } : { label: 'Search: keywords (BM25)', tone: 'ok' });
  }
  if (!listener.supported) c.push({ label: 'No speech input: type instead', tone: 'bad' });
  else if (listener.onDevice) c.push({ label: 'Speech: on device', tone: 'ok' });
  else c.push({ label: 'Speech: Chrome cloud', tone: 'cloud', title: 'Chrome sends speech audio to Google for recognition on this setup' });
  if (ui.saved) {
    c.push(ui.saved.cloud ? { label: 'Progress saved (Firestore)', tone: 'ok', title: 'Text only: notes, step and conversation. Photos are never saved.' }
      : ui.saved.device ? { label: 'Progress saved on this device', tone: 'ok', title: ui.saved.cloud === false ? 'Firestore save failed (check anonymous sign-in and the rules); kept in this browser' : 'Kept in this browser' }
      : { label: 'Progress not saved', tone: 'bad' });
  }
  c.push(navigator.onLine ? { label: 'Online' } : { label: 'Offline', tone: 'bad' });
  return c;
}

function render() {
  renderChips(el.chips, chips());
  const s: Session | undefined = session?.state;
  const maxLooks = fb?.settings.maxLooks ?? 12;
  renderCounters(el.counters, s ?? { id: '', scene: null, currentStep: 1, turns: [], looks: 0, startedAt: 0 }, maxLooks);
  renderSavings(el.savings, meter.summary(fb?.settings.sceneModel ?? 'gemini-3.5-flash-lite'));
  if (s) {
    renderTranscript(el.transcript, s.turns, ui.pending);
    renderSteps(el.steps, s.scene, s.currentStep);
    renderScene(el.scene, s.scene);
  }
  const photo = session?.lastPhoto ?? null;
  renderPhoto({ row: el.camrow, fig: el.shot, img: el.shotImg, marks: el.shotMarks, cap: el.shotCap }, photo, focusIds(photo, s?.turns ?? [], s?.scene?.steps.find((x) => x.n === s.currentStep)));
  const started = !!s?.scene;
  el.startBtn.disabled = ui.busy || ui.firebase !== 'ready' || ui.source === 'none';
  el.startBtn.textContent = started ? 'Restart' : 'Start';
  el.micBtn.disabled = !started || !listener.supported;
  el.micBtn.classList.toggle('live', ui.listening);
  // Busy only while a model or the cloud is working. While Glance is just talking, buttons stay live: pressing one
  // stops the speech and runs (run() waits for the spoken reply to wind down).
  const working = ui.busy && !!ui.pending && !speaker.speaking;
  for (const b of [el.prevBtn, el.nextBtn, el.lookBtn]) b.disabled = !started || working;
  el.camEmpty.hidden = ui.source !== 'none';
  el.camTools.hidden = ui.source === 'none' || working;
  el.photoView.hidden = ui.source !== 'photo';
  el.photoChangeBtn.textContent = ui.source === 'photo' ? 'Change photo' : 'Use a photo';
  el.camOffBtn.textContent = ui.source === 'photo' ? 'Remove photo' : 'Turn off camera';
  el.camState.hidden = !ui.pending?.startsWith('Looking');
  const offer = session?.pendingLook ?? null;
  el.offer.hidden = !offer || working;
  el.offerText.textContent = offer
    ? (offer.prompt || "That isn't in my notes. If it's about something you can show me, I can take a photo.") +
      (ui.source === 'photo' ? ' You are using an uploaded photo: press Change photo first if you want to send a different one.' : '')
    : '';
  el.camState.textContent = ui.pending ?? '';

  el.resume.hidden = !ui.resumable || !!s?.scene;
  if (ui.resumable) {
    const r = ui.resumable;
    const ago = Math.round((Date.now() - r.updatedAt) / 60000);
    const when = ago < 60 ? `${Math.max(1, ago)} min ago` : ago < 1440 ? `${Math.round(ago / 60)} h ago` : `${Math.round(ago / 1440)} days ago`;
    el.resumeText.replaceChildren(
      Object.assign(document.createElement('b'), { textContent: `Continue: ${r.goal}` }),
      `Step ${r.currentStep} of ${r.scene.steps.length} · ${r.scene.device} · saved ${when}`,
    );
  }
  el.resumeBtn.disabled = ui.busy || ui.firebase !== 'ready';
  const showNano = ui.nano === 'downloadable' || ui.nano === 'downloading';
  el.nanoBox.hidden = !showNano;
  el.nanoText.textContent = ui.nano === 'downloading'
    ? 'Chrome is downloading Gemini Nano. Replies use the cloud until it finishes.'
    : 'Gemini Nano can run on this computer, but it is not downloaded yet. Replies use the cloud until then.';
}

const setPending = (p: string | null) => { ui.pending = p; render(); };

// ---------- camera ----------
/** The photo the user picked (memory only, replaced by the next one, never saved). */
let uploaded: { frame: Frame; url: string } | null = null;
function dropUpload() {
  if (uploaded) URL.revokeObjectURL(uploaded.url);
  uploaded = null;
  el.photoView.removeAttribute('src');
}

el.camBtn.addEventListener('click', async () => {
  el.camBtn.disabled = true;
  try {
    await camera.start(el.video);
    dropUpload();
    ui.source = 'camera';
  } catch (e) {
    el.camEmpty.querySelector('p')!.textContent = (e as Error).message;
  } finally {
    el.camBtn.disabled = false;
    render();
  }
});

// Use a photo instead of the camera: turns the camera off; Take photo then sends this picture.
const pickPhoto = () => { el.photoInput.value = ''; el.photoInput.click(); };
el.photoBtn.addEventListener('click', pickPhoto);
el.photoChangeBtn.addEventListener('click', pickPhoto);
el.photoInput.addEventListener('change', async () => {
  const file = el.photoInput.files?.[0];
  if (!file) return;
  try {
    const frame = await frameFromFile(file);
    camera.stop();
    dropUpload();
    uploaded = { frame, url: URL.createObjectURL(file) };
    el.photoView.src = uploaded.url;
    ui.source = 'photo';
  } catch (e) {
    el.camEmpty.querySelector('p')!.textContent = (e as Error).message;
    if (ui.source !== 'none') setPending((e as Error).message);
  }
  render();
});
el.camOffBtn.addEventListener('click', () => {
  camera.stop();
  dropUpload();
  ui.source = 'none';
  el.camEmpty.querySelector('p')!.textContent = 'Camera is off. Start it again, or use a photo you already took.';
  render();
});

/** Every frame capture flashes the view, so the user sees exactly when a frame leaves the device. */
const visibleCamera: Camera = {
  start: (v) => camera.start(v),
  stop: () => camera.stop(),
  get active() { return ui.source === 'photo' ? !!uploaded : camera.active; },
  async capture(maxSide) {
    if (ui.source === 'photo') {
      if (!uploaded) throw new Error('No photo picked.');
      setPending('Looking at the scene…');
      el.flash.classList.remove('on');
      void el.flash.offsetWidth;
      el.flash.classList.add('on');
      return { ...uploaded.frame };
    }
    if (ui.source !== 'camera') throw new Error('The camera is off. Start it or use a photo.');
    // A short countdown so the user can get the item into position with both hands.
    el.countdown.hidden = false;
    for (const n of [3, 2, 1]) {
      el.countdown.replaceChildren(String(n), Object.assign(document.createElement('small'), { textContent: 'Hold it steady' }));
      await new Promise((r) => setTimeout(r, 800));
    }
    el.countdown.hidden = true;
    setPending('Looking at the scene…');
    el.flash.classList.remove('on');
    void el.flash.offsetWidth;
    el.flash.classList.add('on');
    return camera.capture(maxSide);
  },
};

// ---------- session ----------
function buildSession(f: GlanceFirebase): GlanceSession {
  // Firebase's Part type wants a `type` field; the SDK adds it at runtime (assignPartType), so ModelLike is safe.
  const asModel = (m: unknown) => m as ModelLike;
  // Every model call goes through the savings meter (real token counts for cloud calls).
  meter.reset();
  const mapModel = metered(asModel(f.sceneModel(SCENE_MAP_SCHEMA)), 'look', meter);
  const updateModel = metered(asModel(f.sceneModel(SCENE_UPDATE_SCHEMA)), 'look', meter);
  const locateModel = metered(asModel(f.sceneModel(LOCATE_SCHEMA)), 'locate', meter);
  const guideModel = metered(asModel(getGuideModel(f)), 'guide', meter);
  retriever = createRetriever(embedder, { onProgress: (p) => { ui.embedProgress = p; render(); } });

  // The session passes one scene model; a first look and a look again need different JSON schemas.
  const guideWithStatus: GuideFn = async (model, input) => {
    setPending('Thinking…');
    try {
      return await guide(model, input);
    } finally {
      if (ui.pending === 'Thinking…') setPending(null);
    }
  };

  return createSession({
    camera: visibleCamera,
    firstLook: (_m, frame, goal) => firstLook(mapModel, frame, goal),
    lookAgain: (_m, frame, ctx) => lookAgain(updateModel, frame, ctx),
    mergeUpdate,
    chunkScene,
    retriever,
    guide: guideWithStatus,
    shouldLook,
    sceneModel: mapModel,
    guideModel,
    speaker,
    settings: { lowScoreThreshold: f.settings.lowScoreThreshold, maxLooks: f.settings.maxLooks },
    onUpdate: () => { if (ui.pending?.startsWith('Looking')) ui.pending = null; render(); scheduleSave(); },
    voice: { slower: () => { speaker.rate -= 0.15; }, faster: () => { speaker.rate += 0.15; } },
    locate: (frame, items) => locate(locateModel, frame, items),
  });
}

let guideModelInstance: ReturnType<GlanceFirebase['guideModel']> | null = null;
function getGuideModel(f: GlanceFirebase) {
  guideModelInstance ??= f.guideModel(GUIDE_SCHEMA as unknown as Record<string, unknown>);
  return guideModelInstance;
}

async function run<T>(fn: () => Promise<T>): Promise<T | undefined> {
  // The previous action may still be finishing its speech (callers cancel it first): wait briefly instead of
  // silently dropping the user's question or button press. A cloud look in progress still wins.
  for (let i = 0; ui.busy && i < 60; i++) await new Promise((r) => setTimeout(r, 50));
  if (ui.busy) return undefined;
  ui.busy = true;
  render();
  try {
    return await fn();
  } catch (e) {
    console.error('Glance:', e);
    return undefined;
  } finally {
    ui.busy = false;
    ui.pending = null;
    render();
  }
}

el.goalForm.addEventListener('submit', (e) => {
  e.preventDefault();
  const goal = el.goal.value.trim() || el.goal.placeholder;
  if (!fb || ui.source === 'none') return;
  speaker.cancel();
  void embedder.init((p) => { ui.embedProgress = p; render(); }).catch(() => { ui.embedProgress = -1; render(); });
  session = buildSession(fb);
  el.transcript.replaceChildren();
  ui.resumable = null;
  void run(() => session!.start(goal));
});

// ---------- saved sessions (text only; photos are never saved) ----------
const deviceStore = createDeviceStore();
function stores(): SessionStore[] {
  const uid = fb ? getAuth(fb.app).currentUser?.uid : undefined;
  return fb && uid ? [deviceStore, createCloudStore(fb.db, uid)] : [deviceStore];
}

let saveTimer: ReturnType<typeof setTimeout> | undefined;
function scheduleSave() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(async () => {
    const s = session?.state;
    if (!session || !s?.scene) return;
    const snap: SavedSession = {
      v: 1, id: s.id, goal: session.goal || s.scene.goal, scene: s.scene, currentStep: s.currentStep,
      turns: s.turns, looks: s.looks, startedAt: s.startedAt, updatedAt: Date.now(),
    };
    const r = await saveEverywhere(stores(), snap);
    ui.saved = { at: snap.updatedAt, ...r };
    render();
  }, 1500);
}

async function findResumable() {
  ui.resumable = await latestEverywhere(stores());
  render();
}

el.resumeBtn.addEventListener('click', () => {
  const saved = ui.resumable;
  if (!saved || !fb) return;
  speaker.cancel();
  void embedder.init((p) => { ui.embedProgress = p; render(); }).catch(() => { ui.embedProgress = -1; render(); });
  session = buildSession(fb);
  el.transcript.replaceChildren();
  ui.resumable = null;
  void run(() => session!.restore(saved));
});
el.resumeDrop.addEventListener('click', async () => {
  const saved = ui.resumable;
  ui.resumable = null;
  render();
  if (saved) await removeEverywhere(stores(), saved.id);
});

async function ask(text: string) {
  const q = text.trim();
  if (!q || !session?.state.scene) return;
  speaker.cancel();
  // Show the question straight away, before the guide answers.
  el.transcript.append(Object.assign(document.createElement('div'), { className: 'msg user', textContent: q }));
  el.transcript.scrollTop = el.transcript.scrollHeight;
  const t = await run(() => session!.ask(q));
  // Voice commands are answered by plain code: count them as on-device replies too.
  if (t && t.source === 'rules' && !t.look) {
    meter.addLocal({ kind: 'rules', inTok: Math.ceil(q.length / 4), outTok: Math.ceil(t.said.length / 4), ms: t.ms });
  }
}

el.askForm.addEventListener('submit', (e) => {
  e.preventDefault();
  const q = el.askInput.value;
  el.askInput.value = '';
  void ask(q);
});
el.prevBtn.addEventListener('click', () => { speaker.cancel(); void run(() => session!.prevStep()); });
el.nextBtn.addEventListener('click', () => { speaker.cancel(); void run(() => session!.nextStep()); });
el.lookBtn.addEventListener('click', () => { speaker.cancel(); void run(() => session!.takeLook()); });
el.offerTake.addEventListener('click', () => { speaker.cancel(); void run(() => session!.takeLook()); });
el.offerSkip.addEventListener('click', () => { session?.skipLook(); });
// Click the last photo to show it full width (and again to put it back beside the camera).
el.shot.addEventListener('click', () => el.camrow.classList.toggle('stack'));

// ---------- push to talk (mic button or held space bar) ----------
let heard: string[] = [];
let submitTimer: ReturnType<typeof setTimeout> | undefined;

function pressTalk() {
  if (ui.listening || el.micBtn.disabled || ui.busy) return;
  speaker.cancel(); // barge in: stop Glance talking so the mic doesn't hear it
  clearTimeout(submitTimer);
  heard = [];
  ui.listening = true;
  el.interim.textContent = 'Listening…';
  render();
  listener.start({
    onFinal: (t) => { heard.push(t); el.interim.textContent = heard.join(' '); },
    onInterim: (t) => { el.interim.textContent = [...heard, t].join(' '); },
    onError: (m) => { el.interim.textContent = m; },
  });
}

function releaseTalk() {
  if (!ui.listening) return;
  ui.listening = false;
  listener.stop();
  render();
  // Final results can arrive just after stop(); give them a moment.
  submitTimer = setTimeout(() => {
    const q = heard.join(' ').trim();
    el.interim.textContent = q ? '' : "I didn't catch that. Hold the button while you speak.";
    if (q) void ask(q);
  }, 900);
}

el.micBtn.addEventListener('pointerdown', (e) => { e.preventDefault(); el.micBtn.setPointerCapture(e.pointerId); pressTalk(); });
el.micBtn.addEventListener('pointerup', releaseTalk);
el.micBtn.addEventListener('pointercancel', releaseTalk);
const typing = (t: EventTarget | null) => t instanceof HTMLInputElement || t instanceof HTMLTextAreaElement;
window.addEventListener('keydown', (e) => {
  if (e.code !== 'Space' || e.repeat || typing(e.target)) return;
  e.preventDefault();
  pressTalk();
});
window.addEventListener('keyup', (e) => {
  if (e.code !== 'Space' || typing(e.target)) return;
  e.preventDefault();
  releaseTalk();
});

// ---------- Gemini Nano (download must follow a click) ----------
el.nanoBtn.addEventListener('click', async () => {
  if (!fb) return;
  el.nanoBtn.disabled = true;
  el.nanoProg.hidden = false;
  ui.nano = 'downloading';
  render();
  try {
    await getGuideModel(fb).initializeDeviceModel((p) => { el.nanoProg.value = p; });
  } catch (e) {
    console.warn('Glance: Nano download failed', e);
  }
  ui.nano = await nanoStatus();
  el.nanoBtn.disabled = false;
  el.nanoProg.hidden = true;
  render();
});

// ---------- boot ----------
window.addEventListener('online', render);
window.addEventListener('offline', render);
render();
// Re-check Nano until it is ready: it may finish downloading in the background or via chrome://on-device-internals.
async function pollNano() {
  ui.nano = await nanoStatus();
  render();
  if (ui.nano !== 'available' && ui.nano !== 'no-api') setTimeout(pollNano, 5000);
}
void pollNano();
// The device copy is offered at once; the Firestore copy is checked once Firebase (and sign-in) is ready.
void findResumable();
initFirebase()
  .then((f) => { fb = f; ui.firebase = 'ready'; void findResumable(); })
  .catch((e) => { ui.firebase = 'failed'; ui.firebaseError = (e as Error).message; console.error(e); })
  .finally(render);
