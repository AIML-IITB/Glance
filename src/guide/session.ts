// Session orchestrator: everything is injected so it can be tested with fakes.
import type {
  Camera, ChunkSceneFn, FirstLookFn, GuideFn, LookAgainFn, MergeUpdateFn, ModelLike, Retriever, ShouldLookFn, Speaker,
} from '../contracts';
import { PHOTO_SKIPPED } from '../contracts';
import type { LocateItem } from '../scene/look';
import { tokenize } from '../rag/bm25';
import {
  addMarks, applyChoice, chosenOf, defaultMarks, matchChoice, namedPart, partsInUse, pickMarks, type PhotoMarks,
} from './focus';
import { buildSheet } from './prompt';
import { needsFreshPhoto } from './shouldLook';
import type { Choice, Focus, Frame, GuideReply, Hit, LookReason, SceneMap, SceneUpdate, Session, Step, Turn } from '../types';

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
  /** Boxes named items (the scene's parts and choices) on a photo: one small cloud call per photo. */
  locate?: (frame: Frame, items: LocateItem[]) => Promise<Focus[]>;
  speaker: Speaker;
  settings: { lowScoreThreshold: number; maxLooks: number };
  onUpdate?: (session: Session) => void;
}

/** What the photo panel shows now: the photo, the marks to draw, and who picked them. */
export interface Shown {
  frame: Frame;
  marks: Focus[];
  /** cloud: a look's highlights; device: picked on this device after an answer; step: the current step's parts. */
  from: 'cloud' | 'device' | 'step';
  /** Every box known on this photo (for "show all parts"). */
  all: Focus[];
  /** The locate call is still boxing this photo. */
  locating: boolean;
}

export interface GlanceSession {
  readonly state: Session;
  /** First look. With speak: false the intro is only recorded (the UI says it once its screen is showing). */
  start(goal: string, opts?: { speak?: boolean }): Promise<void>;
  ask(text: string): Promise<Turn | null>;
  /** A photo the user chose to send. lookFor / question: what Glance offered to check (a photo hint). */
  lookNow(opts?: { lookFor?: string; question?: string }): Promise<Turn | null>;
  nextStep(): Promise<void>;
  prevStep(): Promise<void>;
  /** Jump to a step (clamped to the scene's steps) and read it out. */
  goTo(n: number): Promise<void>;
  /** Cloud mode: guide replies come from the cloud model until switched off. */
  setCloudMode(on: boolean): void;
  readonly cloudMode: boolean;
  /** Boxes found before the goal was known (loading screen). Named boxes from the first look replace them. */
  seedMarks(frame: Frame, marks: Focus[]): void;
  /** The photo panel: what to show now (null before the first photo). */
  shown(): Shown | null;
}

const errMsg = (e: unknown) => String((e as any)?.message ?? e);
const joinAnd = (xs: string[]) => (xs.length <= 1 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}`);
const NUMBER_WORDS = ['zero', 'one', 'two', 'three', 'four'];

/** Words that only say "I'm using that one": with nothing else, the turn is a choice, not a question. */
const CHOICE_FILLER = new Set(['use', 'using', 'im', 'm', 'work', 'working', 'with', 'have', 'got', 'one', 'go', 'going',
  'take', 'pick', 'picked', 'choose', 'mine', 'okay', 'ok', 'yes', 'yeah', 'extinguisher', 'here', 'hand', 'hold', 'holding', 'let', 's', 'lets']);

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
  // Boxes known on the last photo (memory only). Highlights after an answer are picked from these.
  let photo: PhotoMarks | null = null;
  let locating = 0;
  // The photo each cloud highlight was drawn on: a later photo makes those boxes meaningless.
  const turnFrame = new WeakMap<Turn, Frame>();
  // New photos sent this session (first look included). maxLooks caps these; re-sending the last photo
  // (highlights, "is this right?") is still a cloud call and is counted in state.looks, but doesn't use up the cap.
  let photosSent = 0;
  const keepPhoto = (frame: Frame) => {
    lastPhoto = { frame, at: Date.now(), step: state.currentStep };
    if (photo?.frame !== frame) photo = { frame, marks: [] };
  };

  /** What to box on a photo, most useful first: the items, then the parts of this step and the next, then the rest. */
  function locateItems(scene: SceneMap, onlyNear = false): LocateItem[] {
    const out: LocateItem[] = [];
    const seen = new Set<string>();
    const add = (id: string, name: string, where?: string) => {
      if (seen.has(id) || !name) return;
      seen.add(id);
      out.push({ id, name, where });
    };
    const chosen = chosenOf(scene);
    if (onlyNear) { if (chosen) add(chosen.id, chosen.label, chosen.tell); }
    else for (const c of scene.choices ?? []) add(c.id, c.label, c.tell);
    const near = scene.steps.filter((s) => s.n === state.currentStep || s.n === state.currentStep + 1);
    const byId = new Map(scene.parts.map((p) => [p.id, p]));
    for (const s of near) for (const id of s.partIds) { const p = byId.get(id); if (p) add(p.id, p.name, p.where); }
    for (const s of near) for (const id of s.fastenerIds) { const f = scene.fasteners.find((x) => x.id === id); if (f) add(f.id, f.type, f.where); }
    if (onlyNear) return out;
    for (const p of partsInUse(scene)) add(p.id, p.name, p.where);
    for (const p of scene.parts) add(p.id, p.name, p.where);
    for (const f of scene.fasteners) add(f.id, f.type, f.where);
    return out;
  }

  /** Boxes the scene's named items on a photo, in the background. Named boxes replace the goal-free ones. */
  function boxPhoto(frame: Frame, items: LocateItem[]) {
    if (!deps.locate || !items.length) return;
    locating++;
    notify();
    deps.locate(frame, items)
      .then((found) => {
        if (!found.length || photo?.frame !== frame) return;
        const named = photo.marks.filter((m) => m.id);
        // Goal-free boxes (no ids) have names that don't match the plan's; drop them once named ones are in.
        photo = addMarks({ frame, marks: named }, frame, found);
      })
      .catch((e) => console.warn('Glance: locating parts failed', e))
      .finally(() => { locating--; notify(); });
  }

  /**
   * One look at the scene with the last photo (or, for 'manual', the photo the user just took). When a new photo is
   * needed it is only suggested (hint): Glance never waits for one.
   */
  async function doLook(reason: LookReason, lookFor: string, question: string): Promise<{ look: NonNullable<Turn['look']>; answer?: string; highlights?: Focus[]; hint?: string; frame?: Frame }> {
    if (!state.scene) return { look: { reason, ms: 0, ok: false } };
    const t0 = Date.now();
    const apply = async (update: SceneUpdate, frame: Frame, reusedPhoto: boolean) => {
      state.scene = deps.mergeUpdate(state.scene!, update);
      // An earlier photo shows the past, so only a new one may move the current step.
      if (update.currentStep && !reusedPhoto) state.currentStep = clampStep(update.currentStep);
      // A merge can shorten the plan, so keep the current step inside it.
      else state.currentStep = clampStep(state.currentStep);
      await reindex();
      if (update.highlights?.length) photo = addMarks(photo, frame, update.highlights);
      if (!reusedPhoto) boxPhoto(frame, locateItems(state.scene, true));
      return { look: { reason, ms: Date.now() - t0, ok: true, reusedPhoto }, answer: update.answer, highlights: update.highlights, frame };
    };
    try {
      if (reason !== 'manual') {
        // The old photo can't show what the user just did: a question about how things are now is answered by a
        // new photo, which Glance offers (no wasted look at the old one, and no stale answer).
        if (!lastPhoto || needsFreshPhoto(question)) return { look: { reason, ms: 0, ok: false }, hint: lookFor };
        state.looks++;
        const reused = { ageSec: (Date.now() - lastPhoto.at) / 1000, takenAtStep: lastPhoto.step };
        const frame = lastPhoto.frame;
        const update = await deps.lookAgain(deps.sceneModel, frame, { scene: state.scene, currentStep: state.currentStep, lookFor, question, reused });
        if (!update.needNewPhoto) return await apply(update, frame, true);
        return { look: { reason, ms: Date.now() - t0, ok: false, reusedPhoto: true }, hint: update.newPhotoOf || lookFor };
      }
      if (photosSent >= settings.maxLooks) {
        await say("I can't look again this session, so I'll go by what I already know.");
        return { look: { reason, ms: Date.now() - t0, ok: false } };
      }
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
      return await apply(update, frame, false);
    } catch (e) {
      // A skipped photo is the user's choice (they moved on); only a real failure is announced.
      if ((e as Error)?.message !== PHOTO_SKIPPED) await say("Sorry, I couldn't take a look just now. Let's carry on with what I know.");
      return { look: { reason, ms: Date.now() - t0, ok: false } };
    }
  }

  async function start(g: string, speak = true) {
    goal = g;
    const t0 = Date.now();
    let frame: Frame;
    try {
      frame = await deps.camera.capture();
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
    // Box the plan's own parts (and the items to choose from) by name, while the intro is spoken.
    boxPhoto(frame, locateItems(scene));
    const first = stepOf(scene, 1);
    const said = introLine(scene, first);
    state.turns.push({ at: Date.now(), heard: g, said, action: 'answer', source: 'rules', chunkIds: [], look: { reason: 'start', ms: Date.now() - t0, ok: true }, ms: Date.now() - t0, step: 1, kind: first?.kind });
    notify();
    if (speak) await say(said);
  }

  /** The user said which of several items they are using: switch the plan on the device (no cloud call). */
  async function switchTo(c: Choice, q: string, t0: number): Promise<{ turn: Turn | null; prefix: string }> {
    const scene = state.scene!;
    const same = scene.chosen === c.id;
    state.scene = applyChoice(scene, c.id, true);
    if (!same) {
      state.currentStep = 1;
      await reindex();
    }
    const mark = photo?.marks.find((m) => m.id === c.id);
    const prefix = same ? `Good, the ${c.label}.` : `Okay, the ${c.label}. I've switched the steps to it.`;
    // Only "I'm using the CO2 one": confirm and read the step. A question as well ("where's the pin on the CO2 one")
    // goes on to the guide with the new plan.
    const label = new Set(tokenize([c.label, ...c.aliases].join(' ').replace(/co₂/gi, 'co2')));
    const rest = tokenize(q.replace(/co₂/gi, 'co2')).filter((w) => !label.has(w) && !CHOICE_FILLER.has(w));
    if (rest.length) return { turn: null, prefix };
    const s = stepOf(state.scene, state.currentStep);
    const said = `${prefix} ${s ? `Step ${NUMBER_WORDS[s.n] ?? s.n}. ${s.instruction}` : ''}`.trim();
    const turn: Turn = { at: t0, heard: q, said, action: 'answer', source: 'rules', chunkIds: [], ms: Date.now() - t0, step: state.currentStep, kind: s?.kind };
    if (mark) turn.localMarks = [mark];
    state.turns.push(turn);
    notify();
    await say(said);
    return { turn, prefix };
  }

  /** The highlight from the previous answer, for "and how do I pull it?". */
  const previousMarks = (): Focus[] | undefined => {
    const t = state.turns.at(-1);
    return t && (t.step ?? 1) === state.currentStep ? t.localMarks ?? t.highlights : undefined;
  };

  async function runAsk(text: string): Promise<Turn | null> {
    const q = text.trim();
    if (!q || !state.scene) return null;
    const t0 = Date.now();

    let prefix = '';
    const choice = matchChoice(state.scene.choices, q);
    if (choice && !(state.scene.chosen === choice.id && state.scene.chosenByUser)) {
      const r = await switchTo(choice, q, t0);
      if (r.turn) return r.turn;
      prefix = r.prefix;
    }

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
    const turn: Turn = { at: t0, heard: q, said: `${prefix} ${reply.say}`.trim(), action: reply.action, source, chunkIds: hits.map((h) => h.chunk.id), ms: 0, step: state.currentStep, kind: reply.kind ?? stepOf(scene, state.currentStep)?.kind };
    const decision = deps.shouldLook({ reply, question: q, hits, lowScoreThreshold: settings.lowScoreThreshold });

    // Highlight from the boxes already on the photo: no cloud call for a part we have already found.
    const previous = previousMarks();
    const known = photo?.marks ?? [];
    const fromQuestion = known.length ? pickMarks({ scene, marks: known, heard: q, said: '', previous }) : [];
    // The full order (question part, reply part, "it", the item named) decides what is marked.
    const local = known.length ? pickMarks({ scene, marks: known, heard: q, said: reply.say, previous }) : [];
    let look = decision.look;
    // A "where / which / what do I pull" question whose part is already boxed (named by the question, or by the
    // answer) is shown on the photo: no cloud call.
    const shownHere = fromQuestion.length ? fromQuestion : local;
    if (decision.reason === 'location' && shownHere.length) {
      look = false;
      // Nano wanted to look, but the part is already boxed: point at it instead.
      if (reply.action === 'need_look') turn.said = `${prefix} ${pointAt(scene, shownHere)}`.trim();
    }
    if (reply.action === 'step_done') {
      // Done is taken at the user's word (no cloud call); a photo to check it is offered, not required.
      look = false;
      turn.photoHint = 'what you just finished';
    }
    if (local.length) turn.localMarks = local;
    if (!look && reply.photo_hint) turn.photoHint = reply.photo_hint;
    // The question is about a part that isn't boxed on the photo: a photo of it would let Glance show it.
    if (!look && !turn.photoHint && !local.length && !locating) {
      const part = namedPart(scene, q);
      if (part && !known.some((m) => m.id === part.id)) turn.photoHint = `the ${part.name}`;
    }

    // A location question is answered by the highlighted photo, so the device's spoken directions are skipped.
    if (look && decision.reason === 'location') turn.said = prefix;
    state.turns.push(turn);
    notify();
    if (turn.said) await say(turn.said);

    if (reply.action === 'step_done') state.currentStep = clampStep(state.currentStep + 1);
    if (look) {
      const r = await doLook(decision.reason ?? 'model_asked', reply.look_for ?? q, q);
      turn.look = r.look;
      // If the look moved the job to another step, the answer belongs with it (that is where it is shown).
      turn.step = state.currentStep;
      if (r.highlights?.length && r.frame) {
        turn.highlights = r.highlights;
        turnFrame.set(turn, r.frame);
        delete turn.localMarks;
      }
      if (r.answer) {
        turn.said = `${turn.said} ${r.answer}`.trim();
        notify();
        await say(r.answer);
      } else if (r.hint) {
        // Glance offers a photo; the user can answer it or carry on.
        turn.photoHint = r.hint;
        const offer = photoOffer(r.hint, q, !!r.look.reusedPhoto);
        const back = decision.reason === 'location' && reply.say ? `${reply.say} ` : '';
        turn.said = `${turn.said} ${back}${offer}`.trim();
        notify();
        await say(`${back}${offer}`);
      } else if (!turn.said || turn.said === prefix) {
        // No photo answer (look failed or skipped): fall back to the device's spoken directions.
        turn.said = `${prefix} ${reply.say}`.trim();
        notify();
        await say(reply.say);
      }
    }
    turn.ms = Date.now() - t0;
    notify();
    return turn;
  }

  async function runLookNow(opts: { lookFor?: string; question?: string } = {}): Promise<Turn | null> {
    if (!state.scene) return null;
    const t0 = Date.now();
    // Without an offer, the photo goes with the user's last question (if they just asked one), so the cloud checks
    // what they actually wanted to know ("is this even a washing machine?").
    const last = [...state.turns].reverse().find((t) => t.heard !== '(manual look)');
    const recentQ = last && last.source !== 'rules' && Date.now() - last.at < 3 * 60_000 ? last.heard : '';
    const question = opts.question || recentQ || 'Look at what is in front of the camera now.';
    const lookFor = opts.lookFor
      ? `${opts.lookFor} (and whether the current step is done)`
      : recentQ ? `${recentQ} (also check what the user is showing now and whether the current step is done)`
        : 'what the user is doing now and whether the current step is done';
    const r = await doLook('manual', lookFor, question);
    const said = r.answer ?? '';
    const turn: Turn = { at: t0, heard: '(manual look)', said, action: 'need_look', source: 'rules', chunkIds: [], look: r.look, ms: Date.now() - t0, step: state.currentStep, kind: 'inspection', highlights: r.highlights };
    if (r.frame && r.highlights?.length) turnFrame.set(turn, r.frame);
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
    // The new step's parts may not be boxed yet on this photo.
    if (photo && lastPhoto && photo.frame === lastPhoto.frame) {
      const missing = locateItems(state.scene, true).filter((i) => !photo!.marks.some((m) => m.id === i.id) && !state.scene!.choices?.some((c) => c.id === i.id));
      if (missing.length && !locating) boxPhoto(photo.frame, missing);
    }
    const s = stepOf(state.scene, n);
    if (s) await say(`Step ${n}. ${s.instruction}`);
  }

  function shown(): Shown | null {
    if (!photo) return null;
    const base = { frame: photo.frame, all: photo.marks, locating: locating > 0 };
    if (!state.scene) return { ...base, marks: photo.marks, from: 'step' };
    // The latest answer on this step decides, if it is about a part; otherwise the step's own parts.
    const t = [...state.turns].reverse().find((x) => (x.step ?? 1) === state.currentStep && x.look?.reason !== 'start');
    if (t?.highlights?.length && t.look?.ok && turnFrame.get(t) === photo.frame) return { ...base, marks: t.highlights, from: 'cloud' };
    if (t?.localMarks?.length) {
      const live = t.localMarks.filter((m) => photo!.marks.includes(m) || photo!.marks.some((k) => k.id && k.id === m.id));
      if (live.length) return { ...base, marks: live, from: 'device' };
    }
    return { ...base, marks: defaultMarks(state.scene, photo.marks, stepOf(state.scene, state.currentStep)), from: 'step' };
  }

  return {
    state,
    start: (g, opts) => serial(() => start(g, opts?.speak ?? true)),
    ask: (t) => serial(() => runAsk(t)),
    lookNow: (opts) => serial(() => runLookNow(opts)),
    nextStep: () => serial(() => moveStep(1)),
    prevStep: () => serial(() => moveStep(-1)),
    goTo: (n) => serial(() => goTo(n)),
    setCloudMode: (on) => { cloudMode = on; notify(); },
    get cloudMode() { return cloudMode; },
    seedMarks(frame, marks) {
      // Named boxes (from the plan) are better than goal-free ones: never replace them.
      if (photo?.frame === frame && photo.marks.some((m) => m.id)) return;
      photo = { frame, marks: [...marks] };
      notify();
    },
    shown,
  };
}

/** Ends a phrase with a full stop unless it already ends a sentence. */
const sentence = (t: string) => {
  const s = t.trim();
  return !s || /[.!?]$/.test(s) ? s : `${s}.`;
};

/** "It's highlighted on the photo: the safety pin, at the top by the handle." */
function pointAt(scene: SceneMap, marks: Focus[]): string {
  const where = (m: Focus) => scene.parts.find((p) => p.id === m.id)?.where;
  if (marks.length === 1) {
    const w = where(marks[0]);
    return `It's highlighted on the photo: the ${marks[0].label}${w ? `, ${w.charAt(0).toLowerCase()}${w.slice(1).replace(/[.]+$/, '')}` : ''}.`;
  }
  return `I've highlighted ${marks.length === 2 ? 'both' : 'all'} on the photo: the ${joinAnd(marks.map((m) => m.label))}. Tell me which one you mean.`;
}

/** The spoken opening: the cloud's summary (or what it sees), which item (if there are several), the main hazard, then step one. */
export function introLine(scene: SceneMap, first: Step | null): string {
  const cs = scene.choices ?? [];
  // With several items Glance asks which one itself: drop the cloud's own "tell me which one" from the summary.
  const summary = cs.length >= 2 && scene.summary
    ? (scene.summary.match(/[^.!?]+[.!?]*/g) ?? []).filter((x) => !/\b(which|tell me)\b/i.test(x)).join(' ').replace(/\s+/g, ' ').trim()
    : scene.summary;
  const opening = sentence(summary || `This looks like ${scene.device}`);
  const chosen = chosenOf(scene);
  const which = cs.length >= 2 && chosen
    ? `${scene.summary ? '' : `I can see ${NUMBER_WORDS[cs.length] ?? cs.length}: ${joinAnd(cs.map((c) => `the ${c.label}`))}. `}Which one are you using${cs.length === 2 ? `, the ${cs[0].label} or the ${cs[1].label}` : ''}? Until you say, I'll go with the ${chosen.label}.`
    : '';
  const hazard = scene.hazards[0] ? `Be careful: ${sentence(scene.hazards[0].charAt(0).toLowerCase() + scene.hazards[0].slice(1))}` : '';
  const next = first ? `Step one. ${sentence(first.instruction)}` : 'Tell me what you would like to do first.';
  return [opening, which, hazard, next].filter(Boolean).join(' ');
}

/** What Glance says when a photo would help: an offer, never a demand. */
export function photoOffer(lookFor: string, question: string, triedOld: boolean): string {
  const clean = (t: string) => t.trim().replace(/[.?!]+$/, '');
  const what = clean(lookFor);
  const lead = triedOld ? "I can't tell that from the earlier photo." : 'That needs a fresh photo.';
  if (!what || what.toLowerCase() === clean(question).toLowerCase()) return `${lead} If you send one, I'll check.`;
  return /^(whether|if|which|what|how|where|when|why|who)\b/i.test(what)
    ? `${lead} If you send a photo, I can check ${what}.`
    : `${lead} If you send a photo of ${what}, I can check.`;
}

/** Kept for callers that still word a photo request directly. */
export function photoRequest(lookFor: string, question: string): string {
  const clean = (t: string) => t.trim().replace(/[.?!]+$/, '');
  const what = clean(lookFor);
  if (!what || what.toLowerCase() === clean(question).toLowerCase()) return 'Can you take a photo so I can check?';
  return /^(whether|if|which|what|how|where|when|why|who)\b/i.test(what)
    ? `Can you take a photo so I can check ${what}?`
    : `Can you take a photo of ${what}?`;
}
