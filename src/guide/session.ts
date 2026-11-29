// Session orchestrator: everything is injected so it can be tested with fakes.
import type {
  Camera, ChunkSceneFn, FirstLookFn, GuideFn, LookAgainFn, MergeUpdateFn, ModelLike, Retriever, ShouldLookFn, Speaker,
} from '../contracts';
import { PHOTO_SKIPPED } from '../contracts';
import { HELP_TEXT, parseCommand, type Command } from './commands';
import { addMarks, applyChoice, chosenOf, defaultMarks, matchChoice, namedMarks, namedPart, partsInUse, pickMarks } from './focus';
import { tokenize } from '../rag/bm25';
import { buildSheet } from './prompt';
import { needsFreshPhoto } from './shouldLook';
import type { Box, Choice, Focus, Frame, GuideReply, Hit, LookReason, SceneMap, SceneUpdate, Session, Step, Turn } from '../types';

/** Something the locate call boxes by name: a part, fastener or choice, with its id. */
type LocateItem = { id: string; name: string; where?: string };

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
  /** Optional speech-rate control for the "slower" / "faster" voice commands. */
  voice?: { slower(): void; faster(): void };
  /**
   * Optional separate "find these named items" call that re-boxes a look's highlights (from Apratim's branch: the big
   * look call can box the right object under the wrong name). Runs in the background after the look, so the spoken
   * answer is not delayed. Without it, or if it fails, the look's own highlight boxes are used.
   */
  locate?: (frame: Frame, items: { id: string; name: string; where?: string }[]) => Promise<Record<string, Box>>;
}

/** A saved session (text only, never photos), as kept by src/store.ts. */
export interface RestoredSession {
  id: string;
  goal: string;
  scene: SceneMap;
  currentStep: number;
  turns: Turn[];
  looks: number;
  startedAt: number;
}

/** The last photo the cloud saw (memory only, replaced by the next one). */
export interface LastPhoto {
  frame: Frame;
  at: number;
  /** The step the user was on when it was taken. */
  step: number;
  /**
   * Boxes known on this photo, for the on-device highlight: the loading screen's findParts boxes (first photo), and the
   * parts the locate call boxed by name (with ids). Cloud highlights stay on their turn.
   */
  marks: Focus[];
  /** True while the locate call is still boxing this photo. */
  locating: boolean;
}

/** What the photo panel marks now, and who picked it. */
export interface Shown {
  frame: Frame;
  marks: Focus[];
  /** 'cloud': a look's highlights; 'device': picked on this device after an answer; 'step': the current step's parts. */
  from: 'cloud' | 'device' | 'step';
  /** Every box known on this photo. */
  all: Focus[];
  /** The locate call is still boxing this photo. */
  locating: boolean;
}

export interface GlanceSession {
  readonly state: Session;
  /** The goal the session was started (or restored) with. */
  readonly goal: string;
  /** The last photo the cloud saw, or null (before the first look, or after a restore). */
  readonly lastPhoto: LastPhoto | null;
  /** Resolves when the locate call for the latest look is done (tests and the UI). */
  whenBoxed(): Promise<void>;
  /** First look. With speak: false the intro is only recorded (the UI says it once its screen is showing). */
  start(goal: string, opts?: { speak?: boolean }): Promise<void>;
  /** Continues a saved session: no photo is taken; the saved notes are re-indexed on the device. */
  restore(saved: RestoredSession): Promise<void>;
  ask(text: string): Promise<Turn | null>;
  /**
   * The user's photo. With an offer's lookFor/question, the photo answers that offer; `exact` sends lookFor as it is
   * (a "done" check names its own step, so "and whether the current step is done" is not added).
   */
  lookNow(opts?: { lookFor?: string; question?: string; exact?: boolean }): Promise<Turn | null>;
  nextStep(): Promise<void>;
  prevStep(): Promise<void>;
  /** Jump to a step (clamped to the scene's steps) and read it out. */
  goTo(n: number): Promise<void>;
  /** Cloud mode: guide replies come from the cloud model until switched off. */
  setCloudMode(on: boolean): void;
  readonly cloudMode: boolean;
  /** The loading screen's goal-free boxes for the first photo. Never replaces boxes named after the plan. */
  seedMarks(frame: Frame, marks: Focus[]): void;
  /** What the photo panel should mark now, or null before there is a photo. */
  shown(): Shown | null;
}

const errMsg = (e: unknown) => String((e as any)?.message ?? e);
const NUMBER_WORDS = ['zero', 'one', 'two', 'three', 'four'];

/** Words that only say "I'm using that one": with nothing else, the turn is a choice, not a question (apratim-ui). */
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
  // The last thing Glance said, for the "repeat" command.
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

  /** What a photo after "done" checks: the step just finished (by then Glance has moved on to the next one). */
  const doneCheck = (n: number): { lookFor: string; question: string } => {
    const s = stepOf(state.scene, n);
    return { lookFor: `whether step ${n} is done${s ? ` (${s.instruction.replace(/[.\s]+$/, '')})` : ''}`, question: `Is step ${n} done?` };
  };

  async function reindex() {
    if (!state.scene) return;
    await deps.retriever.index(deps.chunkScene(state.scene));
  }

  // The last photo the cloud saw, kept in memory only, so a later question can reuse it.
  let lastPhoto: LastPhoto | null = null;
  let boxing: Promise<void> = Promise.resolve();
  // New photos sent this session (first look included). maxLooks caps these; re-sending the last photo
  // (highlights, "is this right?") is still a cloud call and is counted in state.looks, but doesn't use up the cap.
  let photosSent = 0;
  // findParts boxes that arrived before the first look kept the photo (the loading screen boxes it straight away).
  let seed: { frame: Frame; marks: Focus[] } | null = null;
  const keepPhoto = (frame: Frame): LastPhoto => {
    const marks = seed?.frame === frame ? [...seed.marks] : [];
    seed = null;
    lastPhoto = { frame, at: Date.now(), step: state.currentStep, marks, locating: false };
    return lastPhoto;
  };
  // The frame a turn's cloud highlights were found on (boxes only fit their own photo).
  const turnFrame = new WeakMap<Turn, Frame>();

  // Locate calls still running on each photo (the first look's, a look's re-boxing, a step change's): they overlap.
  const pending = new WeakMap<LastPhoto, number>();
  const beginLocate = (photo: LastPhoto) => {
    pending.set(photo, (pending.get(photo) ?? 0) + 1);
    photo.locating = true;
  };
  const endLocate = (photo: LastPhoto) => {
    const n = Math.max(0, (pending.get(photo) ?? 1) - 1);
    pending.set(photo, n);
    photo.locating = n > 0;
    notify();
  };
  const track = (run: Promise<void>) => {
    boxing = Promise.all([boxing, run]).then(() => undefined);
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
    for (const f of scene.fasteners) add(f.id, f.type, f.where);
    return out;
  }

  /**
   * Boxes the plan's own items by name on a photo, in the background (from Apratim's apratim-ui branch). Named boxes
   * have ids, so the on-device highlight can tell parts apart. After the first look they replace every goal-free
   * findParts box; later, only one with the same name gives way.
   */
  function boxPhoto(photo: LastPhoto, items: LocateItem[], replaceUnnamed = false) {
    if (!deps.locate || !items.length) return;
    const wanted = items.slice(0, 20);
    beginLocate(photo);
    notify();
    track(deps.locate(photo.frame, wanted)
      .then((found) => {
        const named: Focus[] = wanted.filter((i) => found[i.id]).map((i) => ({ label: i.name, id: i.id, box: found[i.id] }));
        if (!named.length) return;
        const names = new Set(named.map((m) => m.label.toLowerCase()));
        const kept = photo.marks.filter((m) => m.id || (!replaceUnnamed && !names.has(m.label.toLowerCase())));
        photo.marks = addMarks({ frame: photo.frame, marks: kept }, photo.frame, named).marks;
      })
      .catch((e) => console.warn('Glance: locating parts failed', e))
      .finally(() => endLocate(photo)));
  }

  /** After a step change: box the new step's parts that are not on the photo yet. */
  function boxMissing() {
    const photo = lastPhoto;
    const scene = state.scene;
    if (!photo || !scene || photo.locating) return;
    const missing = locateItems(scene, true).filter((i) => !photo.marks.some((m) => m.id === i.id) && !scene.choices?.some((c) => c.id === i.id));
    boxPhoto(photo, missing);
  }

  /**
   * A look's highlights join the photo's boxes, so a follow-up ("how do I disconnect it?") can mark the part the
   * cloud pointed at. One naming a known part takes that box's place (and its id). From Apratim's apratim-ui branch.
   */
  function rememberHighlights(photo: LastPhoto, highlights: Focus[]) {
    if (!highlights.length) return;
    photo.marks = addMarks({ frame: photo.frame, marks: photo.marks }, photo.frame, highlights.map((h) => ({ ...h }))).marks;
  }

  /**
   * Re-boxes a look's highlights with the separate locate call, in the background, and also boxes the parts of the
   * current and next step by their known names (so "what do I pull out first?" can light up the safety pin after an
   * on-device answer). While it runs, `turn.highlights` is empty, so a wrongly named box never flashes up; if the call
   * fails, the look's own boxes are put back.
   */
  function boxTurn(turn: Turn, photo: LastPhoto, highlights: Focus[]) {
    if (!deps.locate || !state.scene) {
      rememberHighlights(photo, highlights);
      return;
    }
    const scene = state.scene;
    const near = scene.steps.filter((x) => x.n === state.currentStep || x.n === state.currentStep + 1);
    const nearItems = [
      ...scene.parts.filter((p) => near.some((x) => x.partIds.includes(p.id))),
      ...scene.fasteners.filter((f) => near.some((x) => x.fastenerIds.includes(f.id))).map((f) => ({ id: f.id, name: f.type, where: f.where })),
    ];
    const items: { id: string; name: string; where?: string }[] = highlights.map((h, i) => ({ id: `h${i}`, name: h.label }));
    // A step part the highlights already name is not asked for twice.
    const named = new Set(items.map((i) => i.name.toLowerCase()));
    for (const p of nearItems) {
      if (named.has(p.name.toLowerCase())) continue;
      items.push({ id: p.id, name: p.name, where: p.where });
    }
    if (!items.length) {
      rememberHighlights(photo, highlights);
      return;
    }
    const wanted = items.slice(0, 20);
    turn.highlights = highlights.length ? [] : undefined;
    beginLocate(photo);
    track(deps.locate(photo.frame, wanted)
      .then((found) => {
        const fresh = highlights.flatMap((h, i) => (found[`h${i}`] ? [{ label: h.label, box: found[`h${i}`] }] : []));
        turn.highlights = fresh.length ? fresh : undefined;
        // Step parts boxed by name (with ids) join the photo's boxes; a goal-free box with the same name gives way.
        const named: Focus[] = wanted.filter((i) => !/^h\d+$/.test(i.id) && found[i.id]).map((i) => ({ label: i.name, id: i.id, box: found[i.id] }));
        const names = new Set(named.map((m) => m.label.toLowerCase()));
        const kept = photo.marks.filter((m) => m.id || !names.has(m.label.toLowerCase()));
        photo.marks = addMarks({ frame: photo.frame, marks: kept }, photo.frame, named).marks;
        rememberHighlights(photo, fresh);
      })
      .catch(() => {
        turn.highlights = highlights.length ? highlights : undefined;
        rememberHighlights(photo, highlights);
      })
      .finally(() => endLocate(photo)));
  }

  /**
   * One look at the scene with the last photo (or, for 'manual', the photo the user just took). When a new photo is
   * needed it is only offered (hint): Glance never waits for one (from Apratim's apratim-ui branch).
   */
  async function doLook(reason: LookReason, lookFor: string, question: string): Promise<{ look: NonNullable<Turn['look']>; answer?: string; highlights?: Focus[]; photo?: LastPhoto; hint?: string }> {
    if (!state.scene) return { look: { reason, ms: 0, ok: false } };
    const t0 = Date.now();
    const apply = async (update: SceneUpdate, reusedPhoto: boolean, photo: LastPhoto) => {
      state.scene = deps.mergeUpdate(state.scene!, update);
      // An earlier photo shows the past, so only a new one may move the current step.
      if (update.currentStep && !reusedPhoto) state.currentStep = clampStep(update.currentStep);
      // A merge can shorten the plan, so keep the current step inside it.
      else state.currentStep = clampStep(state.currentStep);
      await reindex();
      return { look: { reason, ms: Date.now() - t0, ok: true, reusedPhoto }, answer: update.answer, highlights: update.highlights, photo };
    };
    try {
      if (reason !== 'manual') {
        // The old photo can't show what the user just did: a question about how things are now is answered by a
        // new photo, which Glance offers (no wasted look at the old one, and no stale answer).
        if (!lastPhoto || needsFreshPhoto(question)) return { look: { reason, ms: 0, ok: false }, hint: lookFor };
        state.looks++;
        const photo = lastPhoto;
        const reused = { ageSec: (Date.now() - photo.at) / 1000, takenAtStep: photo.step };
        const update = await deps.lookAgain(deps.sceneModel, photo.frame, { scene: state.scene, currentStep: state.currentStep, lookFor, question, reused });
        if (!update.needNewPhoto) return await apply(update, true, photo);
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
      const photo = keepPhoto(frame);
      state.looks++;
      photosSent++;
      const update = await deps.lookAgain(deps.sceneModel, frame, { scene: state.scene, currentStep: state.currentStep, lookFor, question });
      return await apply(update, false, photo);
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
    // Box the plan's own parts (and the items to choose from) by name, while the intro is spoken.
    if (lastPhoto) boxPhoto(lastPhoto, locateItems(scene), true);
    const first = stepOf(scene, 1);
    const said = introLine(scene, first);
    state.turns.push({ at: Date.now(), heard: g, said, action: 'answer', source: 'rules', chunkIds: [], look: { reason: 'start', ms: Date.now() - t0, ok: true }, ms: Date.now() - t0, step: 1, kind: first?.kind });
    notify();
    if (speak) await say(said);
  }

  async function restore(saved: RestoredSession) {
    goal = saved.goal;
    state.id = saved.id;
    state.scene = saved.scene;
    state.turns = [...saved.turns];
    state.looks = saved.looks;
    state.startedAt = saved.startedAt;
    state.currentStep = clampStep(saved.currentStep);
    state.photoOf = undefined;
    // Photos are never saved, so the next look asks for a new one. The new-photo cap is per visit.
    lastPhoto = null;
    photosSent = 0;
    notify(); // show the saved step while the notes are re-indexed
    await reindex();
    const total = saved.scene.steps.length;
    const s = stepOf(saved.scene, state.currentStep);
    const said = `Welcome back. You're on step ${state.currentStep} of ${total}. ${s?.instruction ?? ''}`.trim();
    state.turns.push({ at: Date.now(), heard: '(resumed)', said, action: 'answer', source: 'rules', chunkIds: [], ms: 0, step: state.currentStep, kind: s?.kind });
    notify();
    await say(said);
  }

  /**
   * The user said which of several items they are using: switch the plan on the device, no cloud call (from
   * apratim-ui). "I'm using the CO2 one" alone is answered here (confirm, read step one); with a question as well
   * ("where's the pin on the CO2 one") the question goes on to the guide with the new plan, after `prefix`.
   */
  async function switchTo(c: Choice, q: string, t0: number): Promise<{ turn: Turn | null; prefix: string }> {
    const scene = state.scene!;
    const same = scene.chosen === c.id;
    state.scene = applyChoice(scene, c.id, true);
    if (!same) {
      state.currentStep = 1;
      await reindex();
      boxMissing();
    }
    const prefix = same ? `Good, the ${c.label}.` : `Okay, the ${c.label}. I've switched the steps to it.`;
    const label = new Set(tokenize([c.label, ...c.aliases].join(' ').replace(/co₂/gi, 'co2')));
    const rest = tokenize(q.replace(/co₂/gi, 'co2')).filter((w) => !label.has(w) && !CHOICE_FILLER.has(w));
    if (rest.length) return { turn: null, prefix };
    const s = stepOf(state.scene, state.currentStep);
    const said = `${prefix} ${s ? `Step ${NUMBER_WORDS[s.n] ?? s.n}. ${s.instruction}` : ''}`.trim();
    const turn: Turn = { at: t0, heard: q, said, action: 'answer', source: 'rules', chunkIds: [], ms: Date.now() - t0, step: state.currentStep, kind: s?.kind };
    const mark = lastPhoto?.marks.find((m) => m.id === c.id);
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

  /**
   * What the photo panel marks: the latest answer on this step decides (a look's highlights, or the parts picked on
   * this device), otherwise the current step's parts. From Apratim's apratim-ui branch.
   */
  function shown(): Shown | null {
    if (!lastPhoto) return null;
    const photo = lastPhoto;
    const base = { frame: photo.frame, all: photo.marks, locating: photo.locating };
    if (!state.scene) return { ...base, marks: photo.marks, from: 'step' };
    const t = [...state.turns].reverse().find((x) => (x.step ?? 1) === state.currentStep && x.look?.reason !== 'start');
    // A look's highlights (empty while the locate call re-boxes them, so a wrongly named box never flashes up).
    if (t?.look?.ok && t.highlights && turnFrame.get(t) === photo.frame && (t.highlights.length || photo.locating)) {
      return { ...base, marks: t.highlights, from: 'cloud' };
    }
    if (t && !t.look && t.localMarks?.length) {
      // Only marks still on this photo (a new photo replaces the boxes).
      const live = t.localMarks.filter((m) => photo.marks.includes(m) || photo.marks.some((k) => k.id && k.id === m.id));
      if (live.length) return { ...base, marks: live, from: 'device' };
    }
    return { ...base, marks: defaultMarks(state.scene, photo.marks, stepOf(state.scene, state.currentStep)), from: 'step' };
  }

  async function runAsk(text: string): Promise<Turn | null> {
    const q = text.trim();
    if (!q || !state.scene) return null;
    // Short whole-sentence voice commands ("next", "repeat", "slower") are handled by rules: instant, offline, no model.
    const cmd = parseCommand(q);
    if (cmd) return runCommand(cmd, q);
    const t0 = Date.now();
    // Several similar items: "the CO2 one" switches the plan on the device first.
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
    let look = decision.look;
    const done = reply.action === 'step_done';
    // Highlight from the boxes already on the photo: the part the question names, else the part the reply names,
    // else the previous highlight for "it". Not for "done": Nano's wording may name a part of the finished step, and
    // the photo would cover the next step's card.
    const known = lastPhoto?.marks ?? [];
    const previous = previousMarks();
    const local = known.length && !done ? pickMarks({ scene, marks: known, heard: q, said: reply.say, previous }) : [];
    if (look && !done && decision.reason === 'location') {
      // "Where is / which / what do I pull" about a part already boxed: shown on the photo, no cloud call (from
      // apratim-ui). The part the question names decides; the reply's part only if the question names none.
      // If it names a part of the plan, only that part's own box will do: "where is the battery connector?" with only
      // the battery boxed goes to the cloud, instead of marking the whole battery (found in a live run).
      const fromQuestion = known.length ? pickMarks({ scene, marks: known, heard: q, said: '', previous }) : [];
      const asked = namedPart(scene, q);
      const isAsked = (m: Focus) => !!asked && (m.id === asked.id || m.label.toLowerCase() === asked.name.toLowerCase());
      const shownHere = asked ? fromQuestion.filter(isAsked) : fromQuestion.length ? fromQuestion : local;
      if (shownHere.length) {
        look = false;
        turn.localMarks = shownHere;
        // Nano wanted to look, but the part is already boxed: point at it instead.
        if (reply.action === 'need_look') turn.said = `${prefix} ${pointAt(scene, shownHere)}`.trim();
      }
    }
    if (done) {
      // Done is taken at the user's word (no cloud call); a photo to check it is offered, not required.
      look = false;
      turn.photoHint = DONE_HINT;
      turn.photoAsk = doneCheck(state.currentStep);
      // The next step is read from the plan, not Nano's wording: Nano tended to repeat its last line instead.
      const n = clampStep(state.currentStep + 1);
      turn.said = doneLine(state.currentStep, () => (n === state.currentStep ? '' : `Step ${n}. ${sentence(stepOf(scene, n)?.instruction ?? '')}`.trim()));
    }
    // Nano's own photo suggestion, except on "done" (the next step's card must stay in view; "done" has its own check).
    if (!look && reply.photo_hint && !done) turn.photoHint = reply.photo_hint;
    if (!look && !turn.localMarks && local.length) turn.localMarks = local;
    // A question about a part of the job that isn't boxed on the photo: a photo of it would let Glance show it.
    // Not while boxes are still being found (it may be on the photo after all).
    if (!look && !done && !turn.photoHint && !turn.localMarks && lastPhoto && !lastPhoto.locating) {
      const part = namedPart(scene, q);
      if (part && !known.some((m) => m.id === part.id) && !namedMarks(known, part.name).length) turn.photoHint = `the ${part.name}`;
    }
    // A location question is answered by the highlighted photo, so the device's spoken directions are skipped.
    if (look && decision.reason === 'location') turn.said = prefix;
    state.turns.push(turn);
    notify();
    if (turn.said) await say(turn.said);

    if (reply.action === 'step_done') {
      state.currentStep = clampStep(state.currentStep + 1);
      // Filed under the new step, like the "done" command, so the reply shows with the step it reads out.
      turn.step = state.currentStep;
      boxMissing();
    }
    if (look) {
      const r = await doLook(decision.reason ?? 'model_asked', reply.look_for ?? q, q);
      turn.look = r.look;
      // If the look moved the job to another step, the answer belongs with it (that is where it is shown).
      turn.step = state.currentStep;
      if (r.highlights) turn.highlights = r.highlights;
      if (r.photo) {
        turnFrame.set(turn, r.photo.frame);
        boxTurn(turn, r.photo, r.highlights ?? []);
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
    if (turn.said) lastSaid = turn.said; // "repeat" says the whole reply
    turn.ms = Date.now() - t0;
    notify();
    return turn;
  }

  async function runLookNow(opts: { lookFor?: string; question?: string; exact?: boolean } = {}): Promise<Turn | null> {
    if (!state.scene) return null;
    const t0 = Date.now();
    // An offered photo goes with the offer's question. Otherwise the photo goes with the user's last question if they
    // just asked one (from Apratim's live run: "is this even a washing machine?", then a photo), so the cloud checks
    // what they actually wanted to know.
    const last = [...state.turns].reverse().find((t) => t.heard && !t.heard.startsWith('(') && t.look?.reason !== 'start');
    const recentQ = last && last.source !== 'rules' && Date.now() - last.at < 3 * 60_000 ? last.heard : '';
    const q = opts.question || recentQ || 'Look at what is in front of the camera now.';
    const lookFor = opts.lookFor
      ? (opts.exact ? opts.lookFor : `${opts.lookFor} (and whether the current step is done)`)
      : recentQ
        ? `${recentQ} (also check what the user is showing now and whether the current step is done)`
        : 'what the user is doing now and whether the current step is done';
    const r = await doLook('manual', lookFor, q);
    const said = r.answer ?? '';
    const turn: Turn = { at: t0, heard: '(manual look)', said, action: 'need_look', source: 'rules', chunkIds: [], look: r.look, ms: Date.now() - t0, step: state.currentStep, kind: 'inspection', highlights: r.highlights };
    state.turns.push(turn);
    if (r.photo) {
      turnFrame.set(turn, r.photo.frame);
      boxTurn(turn, r.photo, r.highlights ?? []);
    }
    notify();
    if (r.answer) await say(r.answer);
    return turn;
  }

  /** Voice commands: rules only, no model, no network. Recorded as 'rules' turns (from Apratim's branch). */
  async function runCommand(cmd: Command, heard: string): Promise<Turn> {
    const t0 = Date.now();
    const total = state.scene?.steps.length ?? 0;
    let said = '';
    let speak = true;
    const move = (delta: number) => {
      const n = clampStep(state.currentStep + delta);
      if (n === state.currentStep) {
        if (delta < 0) return "You're on the first step.";
        return total ? `That was the last step, step ${total}.` : 'There are no steps yet.';
      }
      state.currentStep = n;
      const s = stepOf(state.scene, n);
      return s ? `Step ${n}. ${s.instruction}` : `Step ${n}.`;
    };
    // A short line before the step reading, so the conversation shows Glance's side: the step card shows the step
    // itself, and the transcript leaves a trailing "Step N. <instruction>" out.
    const lead = (line: string, reading: string) => (/^Step \d+\./.test(reading) ? `${line} ${reading}` : reading);
    let photoAsk: Turn['photoAsk'];
    let repeated = '';
    switch (cmd) {
      case 'next': said = lead('Okay, next step.', move(1)); break;
      // Done at the user's word (no model, no cloud call); a photo to check it is offered, not required.
      case 'done': photoAsk = doneCheck(state.currentStep); said = doneLine(state.currentStep, () => move(1)); break;
      case 'back': said = lead('Going back.', move(-1)); break;
      case 'repeat':
        repeated = lastSaid;
        said = lastSaid ? `Sure, again. ${lastSaid}` : 'I have not said anything yet.';
        break;
      case 'where': {
        const s = stepOf(state.scene, state.currentStep);
        said = total ? `You're on step ${state.currentStep} of ${total}. ${s?.instruction ?? ''}`.trim() : 'There are no steps yet.';
        break;
      }
      case 'slower': deps.voice?.slower(); said = 'Okay, I will speak slower.'; break;
      case 'faster': deps.voice?.faster(); said = 'Okay, I will speak faster.'; break;
      case 'stop': deps.speaker.cancel(); said = 'Stopped.'; speak = false; break;
      case 'help': said = HELP_TEXT; break;
    }
    // Filed under the step the user is on after the command, so "next" shows with the new step.
    const turn: Turn = { at: t0, heard, said, action: cmd === 'done' ? 'step_done' : 'answer', source: 'rules', chunkIds: [], ms: Date.now() - t0, step: state.currentStep, kind: 'action' };
    if (photoAsk) {
      turn.photoHint = DONE_HINT;
      turn.photoAsk = photoAsk;
    }
    state.turns.push(turn);
    notify();
    if (cmd === 'next' || cmd === 'back' || cmd === 'done') boxMissing();
    if (speak) await say(said);
    // "Repeat" twice repeats the original line, not "Sure, again. Sure, again. ...".
    if (repeated) lastSaid = repeated;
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
    boxMissing();
    const s = stepOf(state.scene, n);
    if (s) await say(`Step ${n}. ${s.instruction}`);
  }

  return {
    state,
    get goal() { return goal; },
    get lastPhoto() { return lastPhoto; },
    whenBoxed: () => boxing,
    start: (g, opts) => serial(() => start(g, opts?.speak ?? true)),
    restore: (saved) => serial(() => restore(saved)),
    ask: (t) => serial(() => runAsk(t)),
    lookNow: (opts) => serial(() => runLookNow(opts)),
    nextStep: () => serial(() => moveStep(1)),
    prevStep: () => serial(() => moveStep(-1)),
    goTo: (n) => serial(() => goTo(n)),
    setCloudMode: (on) => { cloudMode = on; notify(); },
    get cloudMode() { return cloudMode; },
    seedMarks(frame, marks) {
      if (lastPhoto?.frame !== frame) {
        // The first look hasn't kept the photo yet: keepPhoto picks these up.
        seed = { frame, marks: [...marks] };
        return;
      }
      // Boxes named after the plan are better than goal-free ones: never replace them.
      if (lastPhoto.marks.some((m) => m.id)) return;
      lastPhoto.marks = [...marks];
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

const joinAnd = (xs: string[]) => (xs.length <= 1 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}`);

/** "It's highlighted on the photo: the safety pin, at the top by the handle." (from apratim-ui) */
function pointAt(scene: SceneMap, marks: Focus[]): string {
  const where = (m: Focus) => scene.parts.find((p) => p.id === m.id)?.where;
  if (marks.length === 1) {
    const w = where(marks[0]);
    return `It's highlighted on the photo: the ${marks[0].label}${w ? `, ${w.charAt(0).toLowerCase()}${w.slice(1).replace(/[.]+$/, '')}` : ''}.`;
  }
  return `I've highlighted ${marks.length === 2 ? 'both' : 'all'} on the photo: the ${joinAnd(marks.map((m) => m.label))}. Tell me which one you mean.`;
}

/**
 * The spoken opening: the cloud's summary (or what it sees), which item (if there are several, from apratim-ui), the
 * main hazard, then step one.
 */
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

/** The photo offered after "done": a quiet check, shown under the step rather than in place of it. */
export const DONE_HINT = 'what you just finished';

/**
 * The reply to "done": a short confirmation (what the conversation shows), then the next step read out (the step card
 * shows that part). `next` moves on and returns the step reading; empty or a "last step" line means there is no next.
 */
function doneLine(finished: number, next: () => string): string {
  const reading = next();
  const ok = `Okay, step ${finished} done.`;
  return /^Step \d+\./.test(reading) ? `${ok} ${reading}` : `${ok} That was the last step.`;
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

/** What Glance says when it needs a photo: "of" a thing, or "so I can check" a question ("whether the cable is in"). */
export function photoRequest(lookFor: string, question: string): string {
  const clean = (t: string) => t.trim().replace(/[.?!]+$/, '');
  const what = clean(lookFor);
  if (!what || what.toLowerCase() === clean(question).toLowerCase()) return 'Can you take a photo so I can check?';
  return /^(whether|if|which|what|how|where|when|why|who)\b/i.test(what)
    ? `Can you take a photo so I can check ${what}?`
    : `Can you take a photo of ${what}?`;
}
