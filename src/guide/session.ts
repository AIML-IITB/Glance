// Session orchestrator: everything is injected so it can be tested with fakes.
import type {
  Camera, ChunkSceneFn, FirstLookFn, GuideFn, LookAgainFn, MergeUpdateFn, ModelLike, Retriever, ShouldLookFn, Speaker,
} from '../contracts';
import type { Box, Frame, Hit, LookReason, SceneMap, Session, Step, Turn } from '../types';
import { HELP_TEXT, parseCommand, type Command } from './commands';
import { buildSheet } from './prompt';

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
  speaker: Speaker;
  settings: { lowScoreThreshold: number; maxLooks: number };
  onUpdate?: (session: Session) => void;
  /** Optional speech-rate control for the "slower" / "faster" voice commands. */
  voice?: { slower(): void; faster(): void };
  /**
   * Optional separate "find these named items" call for the boxes on the photo. Runs in the background after a look,
   * so the spoken answer is not delayed. Without it (or if it fails) the boxes from the look itself are used.
   */
  locate?: (frame: Frame, items: { id: string; name: string; where?: string }[]) => Promise<Record<string, Box>>;
}

/** A look Glance wants to take. It never captures on its own: the user presses Take photo or says "ready". */
export interface PendingLook {
  reason: LookReason;
  lookFor: string;
  question: string;
  /** Spoken (and shown) to the user, or empty for a quiet suggestion (weak search match). */
  prompt: string;
}

/** Something to draw on the latest photo. */
export interface PhotoMark {
  id: string;
  label: string;
  kind: 'part' | 'fastener';
  box: Box;
}

/** The latest photo sent to the cloud (memory only, replaced by the next one), with the boxes found in it. */
export interface LastPhoto {
  frame: Frame;
  at: number;
  reason: LookReason;
  marks: PhotoMark[];
  /** Ids the cloud's answer was about (highlighted). */
  focus: string[];
  /** True while the boxes are still being found. */
  locating?: boolean;
}

export interface GlanceSession {
  readonly state: Session;
  /** The look waiting for the user's go-ahead, if any. */
  readonly pendingLook: PendingLook | null;
  /** The latest photo and its boxes, or null before the first look. */
  readonly lastPhoto: LastPhoto | null;
  /** The goal the session was started with. */
  readonly goal: string;
  /** Resolves when the boxes for the latest photo are done (tests and the UI). */
  whenBoxed(): Promise<void>;
  start(goal: string): Promise<void>;
  /** Continues a saved session: no photo is taken; the saved notes are re-indexed on the device. */
  restore(saved: { id: string; goal: string; scene: SceneMap; currentStep: number; turns: Turn[]; looks: number; startedAt: number }): Promise<void>;
  ask(text: string): Promise<Turn | null>;
  /** Takes the pending look, or a general look if none is pending. Always user-initiated. */
  takeLook(): Promise<Turn | null>;
  /** Drops the pending look. */
  skipLook(): void;
  /** Alias of takeLook (the Look now button). */
  lookNow(): Promise<Turn | null>;
  nextStep(): Promise<void>;
  prevStep(): Promise<void>;
}

/** How to show something to the camera. Generic on purpose: it works for any object. */
export const POSITION_TIP =
  'Hold it steady in front of the camera, close enough to fill most of the picture, with the part you mean facing the camera and in good light.';
export const GO_AHEAD = 'Press Take photo, or say ready, when you are set.';

/** Short replies that mean "go ahead and take the photo". */
const READY = /^\s*(ready|i'?m ready|go|go ahead|take it|take the photo|take a photo|take a picture|snap|ok|okay|yes|yep|yeah|sure|now|set)\b[\s.!]*$/i;
const SKIP = /^\s*(no|nope|skip|cancel|never ?mind|not now|don'?t)\b/i;

const errMsg = (e: unknown) => String((e as any)?.message ?? e);

/** Ends a spoken fragment with exactly one full stop. */
const sentenceEnd = (s: string) => s.trim().replace(/[\s.]+$/, '') + (/[!?]$/.test(s.trim()) ? '' : '.');
/** "Two wall-mounted ..." reads as a new sentence mid-line; lower-case the first letter unless it is an acronym. */
const midSentence = (s: string) =>
  /^(A|An|The|Two|Three|One|Some|Several|Old|New|Small|Large|Red|Black|White|Silver|Grey|Gray|Wall|Front|Top)\b/.test(s) ? s[0].toLowerCase() + s.slice(1) : s;

/** The first thing Glance says after the first look: what it sees, one safety line, then step one. */
export function introLine(device: string, hazard: string | undefined, firstStep: string | undefined): string {
  const parts = [`This looks like ${sentenceEnd(midSentence(device.trim()) || 'the item')}`];
  if (hazard?.trim()) parts.push(`Safety first: ${sentenceEnd(midSentence(hazard.trim()))}`);
  parts.push(firstStep?.trim() ? `Step one: ${sentenceEnd(firstStep)}` : 'Tell me what you would like to do first.');
  return parts.join(' ').replace(/\s+/g, ' ').trim();
}

export function createSession(deps: SessionDeps): GlanceSession {
  const { settings } = deps;
  const state: Session = { id: `s${Date.now().toString(36)}`, scene: null, currentStep: 1, turns: [], looks: 0, startedAt: Date.now() };
  let goal = '';
  let pending: PendingLook | null = null;
  let lastPhoto: LastPhoto | null = null;
  const marksOf = (parts: { id: string; name: string; box?: Box }[], fasteners: { id: string; type: string; box?: Box }[]): PhotoMark[] => [
    ...parts.filter((p) => p.box).map((p) => ({ id: p.id, label: p.name, kind: 'part' as const, box: p.box! })),
    ...fasteners.filter((f) => f.box).map((f) => ({ id: f.id, label: f.type, kind: 'fastener' as const, box: f.box! })),
  ];
  let queue: Promise<unknown> = Promise.resolve();
  let boxing: Promise<void> = Promise.resolve();

  type Findable = { id: string; name: string; where?: string; kind: PhotoMark['kind'] };
  const findables = (parts: { id: string; name: string; where?: string }[], fasteners: { id: string; type: string; where?: string }[]): Findable[] => [
    ...parts.map((p) => ({ id: p.id, name: p.name, where: p.where, kind: 'part' as const })),
    ...fasteners.map((f) => ({ id: f.id, name: f.type, where: f.where, kind: 'fastener' as const })),
  ];
  /** Sets the photo's boxes: from the locate call when there is one (in the background), else from the look itself. */
  function boxPhoto(photo: LastPhoto, items: Findable[]) {
    if (!deps.locate || !items.length) return;
    const fallback = photo.marks;
    const wanted = [...items.filter((i) => photo.focus.includes(i.id)), ...items.filter((i) => !photo.focus.includes(i.id))].slice(0, 20);
    photo.marks = [];
    photo.locating = true;
    boxing = deps.locate(photo.frame, wanted.map(({ id, name, where }) => ({ id, name, where })))
      .then((found) => {
        photo.marks = wanted.filter((i) => found[i.id]).map((i) => ({ id: i.id, label: i.name, kind: i.kind, box: found[i.id] }));
      })
      .catch(() => {
        photo.marks = fallback;
      })
      .finally(() => {
        photo.locating = false;
        if (lastPhoto === photo) notify();
      });
  }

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
  let lastSaid = '';
  const say = async (t: string) => {
    if (t.trim()) lastSaid = t;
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

  /** One cloud look. Returns what to show/say; never speaks by itself. */
  async function doLook(reason: LookReason, lookFor: string, question: string): Promise<{ look: NonNullable<Turn['look']>; said: string }> {
    if (!state.scene) return { look: { reason, ms: 0, ok: false }, said: '' };
    if (state.looks >= settings.maxLooks) {
      return { look: { reason, ms: 0, ok: false }, said: "I can't look again this session, so I'll go by what I already know." };
    }
    const t0 = Date.now();
    try {
      const frame = await deps.camera.capture();
      state.looks++;
      const update = await deps.lookAgain(deps.sceneModel, frame, { scene: state.scene, currentStep: state.currentStep, lookFor, question });
      // Boxes refer to THIS photo, so marks come from the update itself (before merge can rename ids).
      lastPhoto = {
        frame, at: Date.now(), reason,
        marks: marksOf([...update.addParts, ...update.updateParts], update.addFasteners),
        focus: update.focus ?? [],
      };
      // Also box the parts of the step the user is on and the next one (the safety pin, even if the answer was about
      // the valve wheel), by their known names.
      const known = state.scene;
      const near = (known.steps.filter((s) => s.n === state.currentStep || s.n === state.currentStep + 1));
      const nearParts = known.parts.filter((p) => near.some((s) => s.partIds.includes(p.id)));
      const nearFast = known.fasteners.filter((f) => near.some((s) => s.fastenerIds.includes(f.id)));
      const fresh = [...update.addParts, ...update.updateParts];
      const freshIds = new Set([...fresh.map((p) => p.id), ...update.addFasteners.map((f) => f.id)]);
      boxPhoto(lastPhoto, findables(
        [...fresh, ...nearParts.filter((p) => !freshIds.has(p.id))],
        [...update.addFasteners, ...nearFast.filter((f) => !freshIds.has(f.id))],
      ));
      state.scene = deps.mergeUpdate(state.scene, update);
      if (update.currentStep) state.currentStep = clampStep(update.currentStep);
      await reindex();
      return { look: { reason, ms: Date.now() - t0, ok: true }, said: update.answer || 'I had a look and updated my notes.' };
    } catch {
      return { look: { reason, ms: Date.now() - t0, ok: false }, said: "Sorry, I couldn't take a look just now. Let's carry on with what I know." };
    }
  }

  /** Runs a look and records it as its own turn, so the cloud's answer has its own badge. */
  async function lookTurn(reason: LookReason, lookFor: string, question: string): Promise<Turn> {
    const t0 = Date.now();
    const r = await doLook(reason, lookFor, question);
    const turn: Turn = {
      at: t0, heard: '(look)', said: r.said, action: 'need_look',
      source: r.look.ok ? 'in_cloud' : 'rules', chunkIds: [], look: r.look, ms: Date.now() - t0,
    };
    state.turns.push(turn);
    notify();
    if (r.said) await say(r.said);
    return turn;
  }

  async function start(g: string) {
    goal = g;
    const t0 = Date.now();
    try {
      const frame = await deps.camera.capture();
      state.looks++;
      state.scene = await deps.firstLook(deps.sceneModel, frame, g);
      lastPhoto = { frame, at: Date.now(), reason: 'start', marks: marksOf(state.scene.parts, state.scene.fasteners), focus: [] };
      boxPhoto(lastPhoto, findables(state.scene.parts, state.scene.fasteners));
      state.currentStep = 1;
      await reindex();
    } catch (e) {
      const said = "I couldn't get a clear look at the job. Check the camera and try again.";
      state.turns.push({ at: Date.now(), heard: g, said, action: 'answer', source: 'rules', chunkIds: [], look: { reason: 'start', ms: Date.now() - t0, ok: false }, ms: Date.now() - t0 });
      notify();
      await say(said);
      throw new Error(`first look failed: ${errMsg(e)}`);
    }
    const scene = state.scene!;
    const first = stepOf(scene, 1);
    const said = introLine(scene.device, scene.hazards[0], first?.instruction);
    state.turns.push({ at: Date.now(), heard: g, said, action: 'answer', source: 'rules', chunkIds: [], look: { reason: 'start', ms: Date.now() - t0, ok: true }, ms: Date.now() - t0 });
    notify();
    await say(said);
  }

  async function restore(saved: Parameters<GlanceSession['restore']>[0]) {
    goal = saved.goal;
    state.id = saved.id;
    state.scene = saved.scene;
    state.turns = [...saved.turns];
    state.looks = saved.looks;
    state.startedAt = saved.startedAt;
    state.currentStep = clampStep(saved.currentStep);
    pending = null;
    lastPhoto = null;
    await reindex();
    const total = saved.scene.steps.length;
    const s = stepOf(saved.scene, state.currentStep);
    const said = `Welcome back. You're on step ${state.currentStep} of ${total}. ${s?.instruction ?? ''}`.trim();
    state.turns.push({ at: Date.now(), heard: '(resumed)', said, action: 'answer', source: 'rules', chunkIds: [], ms: 0 });
    notify();
    await say(said);
  }

  async function runAsk(text: string): Promise<Turn | null> {
    const q = text.trim();
    if (!q || !state.scene) return null;
    if (pending) {
      if (READY.test(q)) return runTakeLook();
      if (SKIP.test(q)) {
        pending = null;
        const turn: Turn = { at: Date.now(), heard: q, said: 'Okay, no photo.', action: 'answer', source: 'rules', chunkIds: [], ms: 0 };
        state.turns.push(turn);
        notify();
        await say(turn.said);
        return turn;
      }
    }
    const cmd = parseCommand(q);
    if (cmd) {
      pending = null;
      return runCommand(cmd, q);
    }
    pending = null; // a new question replaces any old offer
    const t0 = Date.now();
    let hits: Hit[] = [];
    try {
      hits = await deps.retriever.search(q, 4);
    } catch {
      hits = [];
    }
    const scene = state.scene;
    const recent = state.turns.slice(-3).map((t) => ({ heard: t.heard === '(look)' ? '(user showed the camera)' : t.heard, said: t.said }));
    const { reply, source } = await deps.guide(deps.guideModel, {
      question: q,
      hits,
      currentStep: stepOf(scene, state.currentStep),
      totalSteps: scene.steps.length,
      device: scene.device,
      goal: goal || scene.goal,
      recent,
      sheet: buildSheet(scene),
    });
    const turn: Turn = { at: t0, heard: q, said: reply.say, action: reply.action, source, chunkIds: hits.map((h) => h.chunk.id), ms: 0 };
    state.turns.push(turn);
    notify();
    await say(reply.say);

    const decision = deps.shouldLook({ reply, question: q, hits, lowScoreThreshold: settings.lowScoreThreshold });
    if (reply.action === 'step_done') state.currentStep = clampStep(state.currentStep + 1);
    if (decision.look) {
      const reason = decision.reason ?? 'model_asked';
      // A weak search match only gets a quiet suggestion in the UI; the other reasons ask out loud.
      const tip = reason === 'low_score' ? ''
        : reason === 'model_asked' ? GO_AHEAD
        : reason === 'step_done' ? `If you want me to check it, show me. ${POSITION_TIP} ${GO_AHEAD}`
        : `${POSITION_TIP} ${GO_AHEAD}`;
      pending = { reason, lookFor: reply.look_for ?? q, question: q, prompt: tip };
      if (tip) {
        turn.said = `${turn.said} ${tip}`.trim();
        notify();
        await say(tip);
      }
    }
    if (turn.said) lastSaid = turn.said; // "repeat" says the whole reply, tip included
    turn.ms = Date.now() - t0;
    notify();
    return turn;
  }

  async function runTakeLook(): Promise<Turn | null> {
    if (!state.scene) return null;
    // Without an offer, the photo goes with the user's last question (if they just asked one), so the cloud
    // checks what they actually wanted to know ("is this even a washing machine?").
    const last = [...state.turns].reverse().find((t) => t.heard !== '(look)');
    const recentQ = last && last.source !== 'rules' && Date.now() - last.at < 3 * 60_000 ? last.heard : '';
    const p = pending ?? {
      reason: 'manual' as LookReason,
      lookFor: recentQ
        ? `${recentQ} (also check what the user is showing now and whether the current step is done)`
        : 'what the user is showing now and whether the current step is done',
      question: recentQ || 'Look at what is in front of the camera now.',
      prompt: '',
    };
    pending = null;
    notify();
    return lookTurn(p.reason, p.lookFor, p.question);
  }

  /** Moves the current step and returns what to say (empty if there is no scene). */
  function stepText(delta: number): string {
    if (!state.scene) return '';
    const total = state.scene.steps.length;
    const n = clampStep(state.currentStep + delta);
    if (n === state.currentStep && delta > 0) return total ? `That was the last step, step ${total}.` : 'There are no steps yet.';
    if (n === state.currentStep && delta < 0) return "You're on the first step.";
    state.currentStep = n;
    const s = stepOf(state.scene, n);
    return s ? `Step ${n}. ${s.instruction}` : `Step ${n}.`;
  }

  async function moveStep(delta: number) {
    if (!state.scene) return;
    const before = state.currentStep;
    const text = stepText(delta);
    notify();
    if (state.currentStep !== before) await say(text);
  }

  /** Voice commands: rules only, no model, no network. Recorded as 'rules' turns. */
  async function runCommand(cmd: Command, heard: string): Promise<Turn> {
    const t0 = Date.now();
    let said = '';
    let speak = true;
    switch (cmd) {
      case 'next': said = stepText(1); break;
      case 'back': said = stepText(-1); break;
      case 'repeat': said = lastSaid || 'I have not said anything yet.'; break;
      case 'where': {
        const total = state.scene?.steps.length ?? 0;
        const s = stepOf(state.scene, state.currentStep);
        said = total ? `You're on step ${state.currentStep} of ${total}. ${s?.instruction ?? ''}`.trim() : 'There are no steps yet.';
        break;
      }
      case 'slower': deps.voice?.slower(); said = 'Okay, I will speak slower.'; break;
      case 'faster': deps.voice?.faster(); said = 'Okay, I will speak faster.'; break;
      case 'stop': deps.speaker.cancel(); said = 'Stopped.'; speak = false; break;
      case 'help': said = HELP_TEXT; break;
    }
    const turn: Turn = { at: t0, heard, said, action: 'answer', source: 'rules', chunkIds: [], ms: Date.now() - t0 };
    state.turns.push(turn);
    notify();
    if (speak) await say(said);
    return turn;
  }

  return {
    state,
    get goal() {
      return goal;
    },
    start: (g) => serial(() => start(g)),
    restore: (saved) => serial(() => restore(saved)),
    ask: (t) => serial(() => runAsk(t)),
    get pendingLook() {
      return pending;
    },
    whenBoxed() {
      return boxing;
    },
    get lastPhoto() {
      return lastPhoto;
    },
    takeLook: () => serial(runTakeLook),
    skipLook: () => {
      pending = null;
      notify();
    },
    lookNow: () => serial(runTakeLook),
    nextStep: () => serial(() => moveStep(1)),
    prevStep: () => serial(() => moveStep(-1)),
  };
}
