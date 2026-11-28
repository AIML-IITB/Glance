// Device-side logic that needs no model: which of several similar items the user means, which boxes to highlight
// after an answer, and when a photo would help. Plain code, so it is fast, free and testable.
//
// Highlights come from the boxes already known on the last photo (the locate call names them after the scene's
// parts and choices). Order after an answer: the part the user named, else the part Glance's reply names, else the
// one from the previous answer when the user says "it" or "that", else the item (choice) the user named. With no
// answer to show, the current step's parts are marked (or, before the user has said which item, the items).
// Started from Apratim's focusIds (src/ui/render.ts on origin/apratim) and local-focus.ts on fix/ui-talk-bugs.
import { tokenize } from '../rag/bm25';
import type { Choice, Focus, Frame, Note, Part, SceneMap, Step } from '../types';

/** The photo the marks were found on, and the marks. Memory only, like every frame. */
export interface PhotoMarks { frame: Frame; marks: Focus[] }

/** Words that name too many things to pick a part on their own ("the screw", "that cable"). */
const VAGUE = new Set(['part', 'thing', 'one', 'piece', 'phone', 'laptop', 'device', 'side', 'top', 'bottom', 'left', 'right',
  'screw', 'cable', 'port', 'button', 'light', 'cover', 'panel', 'front', 'back', 'small', 'big', 'little', 'main']);

/** "CO₂" and "carbon dioxide" both mean co2. */
const norm = (t: string) => t.replace(/co₂/gi, 'co2').replace(/\bcarbon[\s-]+dioxide\b/gi, 'co2 carbon dioxide');
const words = (t: string) => new Set(tokenize(norm(t)));

export const MAX_MARKS = 3;

/**
 * The marks the text names best. A vague word alone isn't enough. Several marks that fit equally well are all
 * returned (up to 3), so an unclear question lights up every candidate instead of none.
 */
export function namedMarks(marks: Focus[], text: string, ignore: Set<string> = new Set()): Focus[] {
  const q = new Set([...words(text)].filter((x) => !ignore.has(x)));
  if (!q.size) return [];
  let best: Focus[] = [];
  let bestScore = 0;
  let bestFit = 0;
  for (const m of marks) {
    const w = new Set([...words(m.label)].filter((x) => !ignore.has(x)));
    const shared = [...w].filter((x) => q.has(x));
    const score = shared.filter((x) => !VAGUE.has(x)).length * 2 + shared.filter((x) => VAGUE.has(x)).length;
    if (score < 2) continue;
    // Same score: the label with fewer extra words fits better ("safety pin" -> "Safety pin", not "Safety pin and seal").
    const fit = w.size ? shared.length / w.size : 0;
    if (score > bestScore || (score === bestScore && fit > bestFit)) { best = [m]; bestScore = score; bestFit = fit; }
    else if (score === bestScore && fit === bestFit) best.push(m);
  }
  return best.slice(0, MAX_MARKS);
}

// ---------- several similar items ----------

export const chosenOf = (scene: SceneMap | null): Choice | undefined => scene?.choices?.find((c) => c.id === scene.chosen);

/** Comparing or asking which one, not saying which one: "which one should I use?", "is the water one better?". */
const COMPARING = /\b(which|should|better|best|or|difference|differ|compare|versus|vs|instead|either|both)\b/i;

/**
 * The item the user says they are using, or null. Only words that belong to one item count ("co2", "black"), so
 * "the extinguisher" picks nothing. Naming two items, or comparing them, picks nothing.
 */
export function matchChoice(choices: Choice[] | undefined, text: string): Choice | null {
  if (!choices || choices.length < 2 || COMPARING.test(text)) return null;
  const q = words(text);
  const sets = choices.map((c) => words([c.label, ...c.aliases].join(' ')));
  const scores = choices.map((_, i) => {
    const others = new Set(sets.flatMap((s, j) => (j === i ? [] : [...s])));
    return [...sets[i]].filter((w) => !others.has(w) && q.has(w)).length;
  });
  const named = scores.filter((s) => s > 0).length;
  if (named !== 1) return null;
  return choices[scores.findIndex((s) => s > 0)];
}

/** The scene with its steps and device switched to that item. */
export function applyChoice(scene: SceneMap, id: string, byUser = true): SceneMap {
  const c = scene.choices?.find((x) => x.id === id);
  if (!c) return scene;
  return { ...scene, steps: c.steps.map((s) => ({ ...s })), device: c.device, chosen: c.id, chosenByUser: byUser || scene.chosenByUser };
}

/** The notes for the job as it is now: the shared ones plus the chosen item's own. */
export function activeNotes(scene: SceneMap): Note[] {
  return [...(scene.notes ?? []), ...(chosenOf(scene)?.notes ?? [])];
}

/** Parts of the item in use (and shared parts): another item's parts are left out. */
export function partsInUse(scene: SceneMap): Part[] {
  const c = scene.chosen;
  return scene.parts.filter((p) => !p.of || !c || p.of === c);
}

// ---------- highlights ----------

const isChoiceMark = (scene: SceneMap, m: Focus) => !!m.id && !!scene.choices?.some((c) => c.id === m.id);

/** Marks of parts the user can mean now: not another item's parts, and not the whole items. */
function partMarks(scene: SceneMap, marks: Focus[]): Focus[] {
  const inUse = new Set(partsInUse(scene).map((p) => p.id));
  const other = new Set(scene.parts.filter((p) => !inUse.has(p.id)).map((p) => p.id));
  return marks.filter((m) => !isChoiceMark(scene, m) && !(m.id && other.has(m.id)));
}

const FOLLOW_UP = /\b(it|that|this|there|them|those|these)\b/i;

/** What to highlight after an answer, from the boxes already on the photo. Empty: nothing in particular. */
export function pickMarks(args: { scene: SceneMap; marks: Focus[]; heard: string; said: string; previous?: Focus[] }): Focus[] {
  const { scene, marks, heard, said, previous } = args;
  const parts = partMarks(scene, marks);
  // Item words ("CO2", "water") say which item, not which part: "the CO2 one" must not pick the "CO2 horn".
  const items = itemWords(scene);
  const fromQuestion = namedMarks(parts, heard, items);
  if (fromQuestion.length) return fromQuestion;
  const fromReply = namedMarks(parts, said, items);
  if (fromReply.length) return fromReply;
  if (previous?.length && FOLLOW_UP.test(heard)) return previous;
  const choice = matchChoiceMark(scene, marks, heard);
  return choice ? [choice] : [];
}

/** Words of the items' names (not aliases: "the one with the horn" must not hide the horn). */
function itemWords(scene: SceneMap): Set<string> {
  return new Set((scene.choices ?? []).flatMap((c) => [...words(c.label)]));
}

function matchChoiceMark(scene: SceneMap, marks: Focus[], text: string): Focus | null {
  const c = matchChoice(scene.choices, text.replace(COMPARING, ' '));
  return (c && marks.find((m) => m.id === c.id)) || null;
}

/** The marks of a step's parts and fasteners. */
export function stepMarks(marks: Focus[], step: Step | null | undefined): Focus[] {
  if (!step) return [];
  const ids = new Set([...step.partIds, ...step.fastenerIds]);
  return marks.filter((m) => m.id && ids.has(m.id));
}

/** Marked when no answer is being shown: the items until the user says which one, then the step's parts. */
export function defaultMarks(scene: SceneMap, marks: Focus[], step: Step | null | undefined): Focus[] {
  if (scene.choices?.length && !scene.chosenByUser) {
    const items = marks.filter((m) => isChoiceMark(scene, m));
    if (items.length) return items;
  }
  return stepMarks(marks, step);
}

/** A part of the job the text names (by the scene's own names), or null. */
export function namedPart(scene: SceneMap, text: string): Part | null {
  const parts = partsInUse(scene);
  const hit = namedMarks(parts.map((p) => ({ label: p.name, id: p.id, box: [0, 0, 1, 1] as Focus['box'] })), text);
  return hit.length === 1 ? parts.find((p) => p.id === hit[0].id) ?? null : null;
}

/**
 * Adds marks to what we know about a photo. Same photo: a mark for the same part (id) or label replaces the old one.
 * A different photo: its marks replace the old ones, since boxes only fit the photo they were found on.
 */
export function addMarks(known: PhotoMarks | null, frame: Frame, marks: Focus[]): PhotoMarks {
  if (!known || known.frame !== frame) return { frame, marks: [...marks] };
  const key = (m: Focus) => m.id ?? m.label.toLowerCase();
  const byKey = new Map(known.marks.map((m) => [key(m), m]));
  for (const m of marks) {
    // A cloud highlight without an id that names a known part takes that part's place.
    const same = !m.id ? known.marks.find((k) => k.label.toLowerCase() === m.label.toLowerCase()) : undefined;
    if (same) byKey.delete(key(same));
    byKey.set(same?.id ?? key(m), same?.id ? { ...m, id: same.id } : m);
  }
  return { frame, marks: [...byKey.values()] };
}
