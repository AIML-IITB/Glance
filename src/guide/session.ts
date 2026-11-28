// Session orchestrator: everything is injected so it can be tested with fakes.
import type {
  Camera, ChunkSceneFn, FirstLookFn, GuideFn, LookAgainFn, MergeUpdateFn, ModelLike, Retriever, ShouldLookFn, Speaker,
} from '../contracts';
import { PHOTO_SKIPPED } from '../contracts';
import { buildSheet } from './prompt';
import { needsFreshPhoto } from './shouldLook';
import type { Focus, Frame, GuideReply, Hit, LookReason, SceneMap, SceneUpdate, Session, Step, Turn } from '../types';

export interface SessionDeps {
  camera: Camera;
  firstLook: FirstLookFn;
  lookAgain: LookAgainFn;
  mergeUpdate: MergeUpdateFn;
  chunkScene: ChunkSceneFn;
  retriever: Retriever;
  guide: GuideFn;
  shouldLook: ShouldLookFn;
  sceneModel: ModelLike;
  guideModel: ModelLike;
  /** Cloud-only guide model used while cloud mode is on. Without it, cloud mode keeps the normal guide model. */
  cloudGuideModel?: ModelLike;
  speaker: Speaker;
  settings: { lowScoreThreshold: number; maxLooks: number };
  onUpdate?: (session: Session) => void;
}

export interface GlanceSession {
  readonly state: Session;
  /** First look. With speak: false the intro is only recorded (the UI says it once its screen is showing). */
  start(goal: string, opts?: { speak?: boolean }): Promise<void>;
  ask(text: string): Promise<Turn | null>;
  lookNow(): Promise<Turn | null>;
  nextStep(): Promise<void>;
  prevStep(): Promise<void>;
  /** Jump to a step (clamped to the scene's steps) and read it out. */
  goTo(n: number): Promise<void>;
  /** Cloud mode: guide replies come from the cloud model until switched off. */
  setCloudMode(on: boolean): void;
  readonly cloudMode: boolean;
}

const errMsg = (e: unknown) => String((e as any)?.message ?? e);

export function createSession(deps: SessionDeps): GlanceSession {
  const { settings } = deps;
  const state: Session = { id: `s${Date.now().toString(36)}`, scene: null, currentStep: 1, turns: [], looks: 0, startedAt: Date.now() };
  let goal = '';
  let cloudMode = false;
  let queue: Promise<unknown> = Promise.resolve();

  const notify = () => {
    try {
      deps.onUpdate?.(state);
    } catch {
      /* UI errors must not break the loop */
    }
  };
  const serial = <T>(fn: () => Promise<T>): Promise<T> => {
    const run = queue.then(fn, fn);
    queue = run.catch(() => undefined);
    return run;
  };
  const say = async (t: string) => {
    try {
      await deps.speaker.say(t);
    } catch {
      /* speech failure is not fatal */
    }
  };

  const stepOf = (scene: SceneMap | null, n: number): Step | null => scene?.steps.find((s) => s.n === n) ?? null;
  const clampStep = (n: number) => {
    const total = state.scene?.steps.length ?? 0;
    return Math.max(1, Math.min(total || 1, n));
  };

  async function reindex() {
    if (!state.scene) return;
    await deps.retriever.index(deps.chunkScene(state.scene));
  }

  // The last photo the cloud saw, kept in memory only, so a later question can reuse it.
  let lastPhoto: { frame: Frame; at: number; step: number } | null = null;
  // New photos sent this session (first look included). maxLooks caps these; re-sending the last photo
  // (highlights, "is this right?") is still a cloud call and is counted in state.looks, but doesn't use up the cap.
  let photosSent = 0;
  const keepPhoto = (frame: Frame) => { lastPhoto = { frame, at: Date.now(), step: state.currentStep }; };

  /**
   * One look at the scene. Unless the user pressed the camera ('manual'), the last photo is tried first;
   * a new one is asked for only when the cloud says that photo can't answer.
   */
  async function doLook(reason: LookReason, lookFor: string, question: string): Promise<{ look: NonNullable<Turn['look']>; answer?: string; highlights?: Focus[] }> {
    if (!state.scene) return { look: { reason, ms: 0, ok: false } };
    const t0 = Date.now();
    const outOfLooks = async () => {
      await say("I can't look again this session, so I'll go by what I already know.");
      return { look: { reason, ms: Date.now() - t0, ok: false } };
    };
    const apply = async (update: SceneUpdate, reusedPhoto: boolean) => {
      state.scene = deps.mergeUpdate(state.scene!, update);
      // An earlier photo shows the past, so only a new one may move the current step.
      if (update.currentStep && !reusedPhoto) state.currentStep = clampStep(update.currentStep);
      // A merge can shorten the plan, so keep the current step inside it.
      else state.currentStep = clampStep(state.currentStep);
      await reindex();
      return { look: { reason, ms: Date.now() - t0, ok: true, reusedPhoto }, answer: update.answer, highlights: update.highlights };
    };
    try {
      // The old photo can't show what the user just did: a question about how things are now goes straight to a new
      // photo (no wasted look at the old one, and no stale answer). A reported step_done still sends the old photo
      // first, so the cloud can name exactly what to photograph ("the open bottom cover"); it reliably asks there.
      const fresh = needsFreshPhoto(question);
      if (lastPhoto && reason !== 'manual' && !fresh) {
        state.looks++;
        const reused = { ageSec: (Date.now() - lastPhoto.at) / 1000, takenAtStep: lastPhoto.step };
        const update = await deps.lookAgain(deps.sceneModel, lastPhoto.frame, { scene: state.scene, currentStep: state.currentStep, lookFor, question, reused });
        if (!update.needNewPhoto) return await apply(update, true);
        lookFor = update.newPhotoOf || lookFor;
      }
      if (photosSent >= settings.maxLooks) return await outOfLooks();
      if (reason !== 'manual') await say(photoRequest(lookFor, question));
      state.photoOf = lookFor;
      notify();
      const frame = await deps.camera.capture().finally(() => {
        state.photoOf = undefined;
        notify();
      });
      keepPhoto(frame);
      state.looks++;
      photosSent++;
      const update = await deps.lookAgain(deps.sceneModel, frame, { scene: state.scene, currentStep: state.currentStep, lookFor, question });
      return await apply(update, false);
    } catch (e) {
      // A skipped photo is the user's choice (they moved on); only a real failure is announced.
      if ((e as Error)?.message !== PHOTO_SKIPPED) await say("Sorry, I couldn't take a look just now. Let's carry on with what I know.");
      return { look: { reason, ms: Date.now() - t0, ok: false } };
    }
  }

  async function start(g: string, speak = true) {
    goal = g;
    const t0 = Date.now();
    try {
      const frame = await deps.camera.capture();
      keepPhoto(frame);
      state.looks++;
      photosSent++;
      state.scene = await deps.firstLook(deps.sceneModel, frame, g);
      state.currentStep = 1;
      await reindex();
    } catch (e) {
      const said = "I couldn't get a clear look at the job. Check the camera and try again.";
      state.turns.push({ at: Date.now(), heard: g, said, action: 'answer', source: 'rules', chunkIds: [], look: { reason: 'start', ms: Date.now() - t0, ok: false }, ms: Date.now() - t0, step: 1 });
      notify();
      await say(said);
      throw new Error(`first look failed: ${errMsg(e)}`);
    }
    const scene = state.scene!;
    const first = stepOf(scene, 1);
    const said = introLine(scene, first);
    state.turns.push({ at: Date.now(), heard: g, said, action: 'answer', source: 'rules', chunkIds: [], look: { reason: 'start', ms: Date.now() - t0, ok: true }, ms: Date.now() - t0, step: 1, kind: first?.kind });
    notify();
    if (speak) await say(said);
  }

  async function runAsk(text: string): Promise<Turn | null> {
    const q = text.trim();
    if (!q || !state.scene) return null;
    const t0 = Date.now();
    let hits: Hit[] = [];
    try {
      hits = await deps.retriever.search(q, 4);
    } catch {
      hits = [];
    }
    const scene = state.scene;
    const recent = state.turns.slice(-3).map((t) => ({ heard: t.heard, said: t.said }));
    let reply: GuideReply;
    let source: Turn['source'];
    try {
      const model = cloudMode && deps.cloudGuideModel ? deps.cloudGuideModel : deps.guideModel;
      ({ reply, source } = await deps.guide(model, {
        question: q,
        hits,
        currentStep: stepOf(scene, state.currentStep),
        totalSteps: scene.steps.length,
        device: scene.device,
        goal: goal || scene.goal,
        recent,
        sheet: buildSheet(scene),
      }));
    } catch (e) {
      // The guide model failed (Nano crash, network). Same fallback as an unparseable reply: let the cloud look.
      console.warn('Glance: guide model failed', e);
      reply = { action: 'need_look', say: 'Let me take a look.', look_for: q };
      source = 'rules';
    }
    const turn: Turn = { at: t0, heard: q, said: reply.say, action: reply.action, source, chunkIds: hits.map((h) => h.chunk.id), ms: 0, step: state.currentStep, kind: reply.kind ?? stepOf(scene, state.currentStep)?.kind };
    const decision = deps.shouldLook({ reply, question: q, hits, lowScoreThreshold: settings.lowScoreThreshold });
    // A location question is answered by the highlighted photo, so the device's spoken directions are skipped.
    if (decision.reason === 'location') turn.said = '';
    state.turns.push(turn);
    notify();
    if (turn.said) await say(reply.say);

    if (reply.action === 'step_done') state.currentStep = clampStep(state.currentStep + 1);
    if (decision.look) {
      const r = await doLook(decision.reason ?? 'model_asked', reply.look_for ?? q, q);
      turn.look = r.look;
      // If the look moved the job to another step, the answer belongs with it (that is where it is shown).
      turn.step = state.currentStep;
      if (r.highlights) turn.highlights = r.highlights;
      if (r.answer) {
        turn.said = `${turn.said} ${r.answer}`.trim();
        notify();
        await say(r.answer);
      } else if (!turn.said) {
        // No photo answer (look failed or skipped): fall back to the device's spoken directions.
        turn.said = reply.say;
        notify();
        await say(reply.say);
      }
    }
    turn.ms = Date.now() - t0;
    notify();
    return turn;
  }

  async function runLookNow(): Promise<Turn | null> {
    if (!state.scene) return null;
    const t0 = Date.now();
    const q = 'Look at what is in front of the camera now.';
    const r = await doLook('manual', 'what the user is doing now and whether the current step is done', q);
    const said = r.answer ?? '';
    const turn: Turn = { at: t0, heard: '(manual look)', said, action: 'need_look', source: 'rules', chunkIds: [], look: r.look, ms: Date.now() - t0, step: state.currentStep, kind: 'inspection', highlights: r.highlights };
    state.turns.push(turn);
    notify();
    if (r.answer) await say(r.answer);
    return turn;
  }

  async function moveStep(delta: number) {
    return goTo(state.currentStep + delta);
  }

  async function goTo(target: number) {
    if (!state.scene) return;
    const n = clampStep(target);
    if (n === state.currentStep) return;
    state.currentStep = n;
    notify();
    const s = stepOf(state.scene, n);
    if (s) await say(`Step ${n}. ${s.instruction}`);
  }

  return {
    state,
    start: (g, opts) => serial(() => start(g, opts?.speak ?? true)),
    ask: (t) => serial(() => runAsk(t)),
    lookNow: () => serial(runLookNow),
    nextStep: () => serial(() => moveStep(1)),
    prevStep: () => serial(() => moveStep(-1)),
    goTo: (n) => serial(() => goTo(n)),
    setCloudMode: (on) => { cloudMode = on; notify(); },
    get cloudMode() { return cloudMode; },
  };
}

/** Ends a phrase with a full stop unless it already ends a sentence. */
const sentence = (t: string) => {
  const s = t.trim();
  return !s || /[.!?]$/.test(s) ? s : `${s}.`;
};

/** The spoken opening: the cloud's summary (or what it sees), the main hazard, then step one. */
export function introLine(scene: SceneMap, first: Step | null): string {
  const opening = sentence(scene.summary ?? `This looks like ${scene.device}`);
  const hazard = scene.hazards[0] ? `Be careful: ${sentence(scene.hazards[0].charAt(0).toLowerCase() + scene.hazards[0].slice(1))}` : '';
  const next = first ? `Step one. ${sentence(first.instruction)}` : 'Tell me what you would like to do first.';
  return [opening, hazard, next].filter(Boolean).join(' ');
}

/** What Glance says when it needs a photo: "of" a thing, or "so I can check" a question ("whether the cable is in"). */
export function photoRequest(lookFor: string, question: string): string {
  const clean = (t: string) => t.trim().replace(/[.?!]+$/, '');
  const what = clean(lookFor);
  if (!what || what.toLowerCase() === clean(question).toLowerCase()) return 'Can you take a photo so I can check?';
  return /^(whether|if|which|what|how|where|when|why|who)\b/i.test(what)
    ? `Can you take a photo so I can check ${what}?`
    : `Can you take a photo of ${what}?`;
}
