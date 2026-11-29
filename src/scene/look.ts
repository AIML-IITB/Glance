// Cloud looks: image first, then text; defensive parsing; retry on 429 / network errors.
import type { FirstLookFn, LookAgainFn, ModelLike, ModelPart } from '../contracts';
import type { Box, Choice, Fastener, Focus, Frame, Note, Part, SceneMap, SceneUpdate, Step, StepKind } from '../types';
import { findPartsPrompt, firstLookPrompt, lookAgainPrompt, locatePrompt } from './prompt';

export interface LookOptions {
  /** Waits between retries in ms. Default 3s, 8s, 20s. */
  backoffMs?: number[];
  /** Injectable for tests. */
  sleep?: (ms: number) => Promise<void>;
}

export const DEFAULT_BACKOFF_MS = [3000, 8000, 20000];

function isRetryable(err: unknown): boolean {
  const e = err as { status?: number; code?: string | number; message?: string; customErrorData?: { status?: number } };
  const status = e?.status ?? e?.customErrorData?.status;
  if (status === 429 || status === 500 || status === 503 || e?.code === 429) return true;
  const msg = String(e?.message ?? err).toLowerCase();
  return /\b429\b|too many requests|resource.?exhausted|quota|rate.?limit|\b503\b|overloaded|unavailable|fetch failed|network|timed out|timeout|econnreset|etimedout|enotfound/.test(msg);
}

async function generate(model: ModelLike, parts: ModelPart[], opts: LookOptions): Promise<string> {
  const backoff = opts.backoffMs ?? DEFAULT_BACKOFF_MS;
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  for (let attempt = 0; ; attempt++) {
    try {
      const result = await model.generateContent(parts);
      return result.response.text();
    } catch (err) {
      if (attempt >= backoff.length || !isRetryable(err)) throw err;
      await sleep(backoff[attempt]);
    }
  }
}

function imageThenText(frame: Frame, text: string): ModelPart[] {
  return [{ inlineData: { mimeType: frame.mimeType || 'image/jpeg', data: frame.base64 } }, { text }];
}

// ---------- defensive parsing ----------

type Rec = Record<string, unknown>;
const isRec = (v: unknown): v is Rec => typeof v === 'object' && v !== null && !Array.isArray(v);
const asStr = (v: unknown, d = ''): string => (typeof v === 'string' ? v.trim() : typeof v === 'number' ? String(v) : d);
const asArr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const asStrArr = (v: unknown): string[] => asArr(v).map((x) => asStr(x)).filter(Boolean);
const asInt = (v: unknown): number | undefined => {
  const n = typeof v === 'number' ? v : typeof v === 'string' ? Number(v) : NaN;
  return Number.isFinite(n) ? Math.round(n) : undefined;
};

/** Strips ``` fences and pulls out the outermost JSON object. Throws if none. */
export function parseJsonObject(text: string): Rec {
  let t = (text ?? '').trim();
  const fence = t.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence) t = fence[1].trim();
  else t = t.replace(/^```(?:json)?/i, '').replace(/```$/, '').trim();
  const candidates = [t];
  const a = t.indexOf('{');
  const b = t.lastIndexOf('}');
  if (a >= 0 && b > a) candidates.push(t.slice(a, b + 1));
  for (const c of candidates) {
    try {
      const v = JSON.parse(c);
      if (isRec(v)) return v;
    } catch { /* try next */ }
  }
  throw new Error('The model reply was not valid JSON.');
}

/**
 * Makes ids unique within the list; blank, malformed or duplicate ids get the next free number.
 * `remap` (if given) records old id -> new id for the first item with each malformed id, so references to it
 * (fastener.partId, step.partIds, step.fastenerIds) can follow the rename.
 */
function uniquify<T extends { id: string }>(items: T[], prefix: string, remap?: Map<string, string>): T[] {
  const used = new Set<string>();
  const re = new RegExp('^' + prefix + '(\\d+)$');
  const nums = items.map((i) => i.id.match(re)).filter((m): m is RegExpMatchArray => !!m).map((m) => Number(m[1]));
  let next = Math.max(0, ...nums) + 1;
  return items.map((it) => {
    let id = it.id;
    if (!re.test(id) || used.has(id)) {
      while (used.has(prefix + next)) next++;
      id = prefix + next++;
      if (remap && it.id && !re.test(it.id) && !remap.has(it.id)) remap.set(it.id, id);
    }
    used.add(id);
    return { ...it, id };
  });
}

/** [ymin, xmin, ymax, xmax] in 0..1000, clamped and ordered; anything else (or a zero-size box) is dropped. */
export function parseBox(v: unknown): Box | undefined {
  const a = asArr(v).map((x) => (typeof x === 'number' ? x : typeof x === 'string' ? Number(x) : NaN));
  if (a.length !== 4 || a.some((x) => !Number.isFinite(x))) return undefined;
  const c = a.map((x) => Math.max(0, Math.min(1000, Math.round(x))));
  const [y0, y1] = c[0] <= c[2] ? [c[0], c[2]] : [c[2], c[0]];
  const [x0, x1] = c[1] <= c[3] ? [c[1], c[3]] : [c[3], c[1]];
  if (y1 - y0 < 2 || x1 - x0 < 2) return undefined;
  return [y0, x0, y1, x1];
}

function parseParts(raw: unknown, remap?: Map<string, string>): Part[] {
  const out: Part[] = [];
  for (const r of asArr(raw)) {
    if (!isRec(r)) continue;
    const name = asStr(r.name);
    if (!name) continue;
    const p: Part = { id: asStr(r.id), name, where: asStr(r.where), purpose: asStr(r.purpose) };
    const box = parseBox(r.box);
    if (box) p.box = box;
    const of = asStr(r.of);
    if (of) p.of = of;
    out.push(p);
  }
  return uniquify(out, 'p', remap);
}

function parseFasteners(raw: unknown, remap?: Map<string, string>): Fastener[] {
  const out: Fastener[] = [];
  for (const r of asArr(raw)) {
    if (!isRec(r)) continue;
    const type = asStr(r.type);
    if (!type) continue;
    const f: Fastener = { id: asStr(r.id), type, where: asStr(r.where), count: Math.max(1, asInt(r.count) ?? 1) };
    const size = asStr(r.size);
    if (size) f.size = size;
    const partId = asStr(r.partId);
    if (partId) f.partId = partId;
    const box = parseBox(r.box);
    if (box) f.box = box;
    out.push(f);
  }
  return uniquify(out, 'f', remap);
}

function parseSteps(raw: unknown): Step[] {
  const out: Step[] = [];
  for (const r of asArr(raw)) {
    if (!isRec(r)) continue;
    const instruction = asStr(r.instruction);
    if (!instruction) continue;
    const s: Step = {
      n: asInt(r.n) ?? out.length + 1,
      instruction,
      partIds: asStrArr(r.partIds),
      fastenerIds: asStrArr(r.fastenerIds),
      doneWhen: asStr(r.doneWhen) || 'The step looks finished.',
    };
    const w = asStr(r.warning);
    if (w) s.warning = w;
    s.kind = asKind(r.kind);
    out.push(s);
  }
  // Order by the model's own numbering (stable), then renumber 1..n.
  return out.map((s, i) => ({ s, i })).sort((a, b) => a.s.n - b.s.n || a.i - b.i).map(({ s }, i) => ({ ...s, n: i + 1 }));
}

const KINDS: StepKind[] = ['action', 'location', 'inspection', 'testing'];
/** Unknown or missing kinds count as an action, the most common step. */
export const asKind = (v: unknown): StepKind => (KINDS.includes(v as StepKind) ? (v as StepKind) : 'action');

export const MAX_HIGHLIGHTS = 4;

function parseHighlights(v: unknown): Focus[] {
  return asArr(v)
    .map((r) => (isRec(r) ? toFocus(r.label, r.box) : undefined))
    .filter((f): f is Focus => !!f)
    .slice(0, MAX_HIGHLIGHTS);
}

/** A label with a valid 0..1000 box (min < max), or undefined. */
function toFocus(rawLabel: unknown, rawBox: unknown): Focus | undefined {
  const label = asStr(rawLabel);
  const b = asArr(rawBox).map((x) => asInt(x));
  if (!label || b.length !== 4 || b.some((x) => x === undefined || x < 0 || x > 1000)) return undefined;
  const [y0, x0, y1, x1] = b as number[];
  if (y0 >= y1 || x0 >= x1) return undefined;
  return { label, box: [y0, x0, y1, x1] };
}

export const MAX_NOTES = 25;

/** The cloud's teaching notes: question and answer both present, no repeated questions, capped. */
export function parseNotes(v: unknown): Note[] {
  const seen = new Set<string>();
  const out: Note[] = [];
  for (const r of asArr(v)) {
    if (!isRec(r)) continue;
    const q = asStr(r.q);
    const a = asStr(r.a);
    const key = q.toLowerCase();
    if (!q || !a || seen.has(key)) continue;
    seen.add(key);
    out.push({ q, a });
    if (out.length >= MAX_NOTES) break;
  }
  return out;
}

function newId(): string {
  return 'scene-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 7);
}

export function parseSceneMap(text: string, goal: string): SceneMap {
  const o = parseJsonObject(text);
  const partRemap = new Map<string, string>();
  const fastRemap = new Map<string, string>();
  const parts = parseParts(o.parts, partRemap);
  const fasteners = parseFasteners(o.fasteners, fastRemap);
  const partIds = new Set(parts.map((p) => p.id));
  const fastenerIds = new Set(fasteners.map((f) => f.id));
  for (const f of fasteners) {
    if (f.partId) f.partId = partRemap.get(f.partId) ?? f.partId;
    if (f.partId && !partIds.has(f.partId)) delete f.partId;
  }
  const refs = (ids: string[], remap: Map<string, string>, known: Set<string>) =>
    [...new Set(ids.map((id) => remap.get(id) ?? id))].filter((id) => known.has(id));
  const fixSteps = (raw: unknown) => parseSteps(raw).map((s) => ({
    ...s,
    // Step 1 is always the safety step: something the user does.
    ...(s.n === 1 ? { kind: 'action' as const } : {}),
    partIds: refs(s.partIds, partRemap, partIds),
    fastenerIds: refs(s.fastenerIds, fastRemap, fastenerIds),
  }));
  // Several similar items (from apratim-ui): each has its own steps; the plan starts with the best fit (the first).
  const choices = parseChoices(o.choices, fixSteps);
  const choiceIds = new Set(choices.map((c) => c.id));
  for (const p of parts) if (p.of && !choiceIds.has(p.of)) delete p.of;
  const steps = choices.length ? choices[0].steps : fixSteps(o.steps);
  return {
    id: newId(),
    goal: goal.trim() || asStr(o.goal),
    device: (choices.length ? choices[0].device : '') || asStr(o.device) || 'Unknown device',
    ...(asStr(o.summary) ? { summary: asStr(o.summary) } : {}),
    parts,
    fasteners,
    steps,
    hazards: asStrArr(o.hazards),
    unsure: asStrArr(o.unsure),
    notes: parseNotes(o.notes),
    ...(choices.length ? { choices, chosen: choices[0].id } : {}),
    version: 1,
    createdAt: Date.now(),
  };
}

export const MAX_CHOICES = 3;

/** Several similar items, each with its own plan. One item alone is not a choice. Ids are c1, c2, ... in order. */
export function parseChoices(raw: unknown, steps: (raw: unknown) => Step[] = parseSteps): Choice[] {
  const out: Choice[] = [];
  for (const r of asArr(raw)) {
    if (!isRec(r)) continue;
    const label = asStr(r.label);
    const s = steps(r.steps);
    if (!label || !s.length) continue;
    const c: Choice = { id: `c${out.length + 1}`, label, tell: asStr(r.tell), aliases: asStrArr(r.aliases), device: asStr(r.device) || label, steps: s };
    const notes = parseNotes(r.notes);
    if (notes.length) c.notes = notes;
    out.push(c);
    if (out.length >= MAX_CHOICES) break;
  }
  return out.length >= 2 ? out : [];
}

const NO_ANSWER = "I couldn't tell from that picture. Can you show it again?";

export function parseSceneUpdate(text: string): SceneUpdate {
  const o = parseJsonObject(text);
  const partRemap = new Map<string, string>();
  const fastRemap = new Map<string, string>();
  const addParts = parseParts(o.addParts, partRemap);
  const addFasteners = parseFasteners(o.addFasteners, fastRemap).map((f) =>
    f.partId ? { ...f, partId: partRemap.get(f.partId) ?? f.partId } : f,
  );
  // Step refs may point at parts already in the scene, so they are remapped but not filtered here.
  const steps = parseSteps(o.steps).map((s) => ({
    ...s,
    partIds: [...new Set(s.partIds.map((id) => partRemap.get(id) ?? id))],
    fastenerIds: [...new Set(s.fastenerIds.map((id) => fastRemap.get(id) ?? id))],
  }));
  const update: SceneUpdate = {
    answer: asStr(o.answer) || NO_ANSWER,
    addParts,
    updateParts: asArr(o.updateParts).filter(isRec)
      .map((r) => {
        const p: Part = { id: asStr(r.id), name: asStr(r.name), where: asStr(r.where), purpose: asStr(r.purpose) };
        const box = parseBox(r.box);
        if (box) p.box = box;
        return p;
      })
      .filter((p) => p.id),
    addFasteners,
    steps,
    unsure: asStrArr(o.unsure),
  };
  const notes = parseNotes(o.notes);
  if (notes.length) update.notes = notes;
  const device = asStr(o.device);
  if (device) update.device = device;
  // replaceStepsFrom with no replacement steps would silently delete the rest of the plan: ignore it.
  const from = asInt(o.replaceStepsFrom);
  if (from !== undefined && from >= 1 && update.steps.length) update.replaceStepsFrom = from;
  const cur = asInt(o.currentStep);
  if (cur !== undefined && cur >= 1) update.currentStep = cur;
  const highlights = parseHighlights(o.highlights);
  if (highlights.length) update.highlights = highlights;
  if (o.needNewPhoto === true) {
    update.needNewPhoto = true;
    const of = asStr(o.newPhotoOf);
    if (of) update.newPhotoOf = of;
  }
  const focus = [...new Set(asStrArr(o.focus).map((id) => partRemap.get(id) ?? fastRemap.get(id) ?? id))];
  if (focus.length) update.focus = focus;
  return update;
}

// Declared as functions (not `const x: FirstLookFn`) so callers and tests can pass `opts`;
// the contract types only have three parameters, which made the 4th unreachable.
export async function firstLook(model: ModelLike, frame: Frame, goal: string, opts: LookOptions = {}): Promise<SceneMap> {
  const text = await generate(model, imageThenText(frame, firstLookPrompt(goal)), opts);
  return parseSceneMap(text, goal);
}

export async function lookAgain(
  model: ModelLike,
  frame: Frame,
  ctx: Parameters<LookAgainFn>[2],
  opts: LookOptions = {},
): Promise<SceneUpdate> {
  const text = await generate(model, imageThenText(frame, lookAgainPrompt(ctx)), opts);
  return parseSceneUpdate(text);
};

// ---------- find parts (before the goal is known) ----------

export const MAX_PARTS = 12;

export function parseFoundParts(text: string): Focus[] {
  return asArr(parseJsonObject(text).items)
    .map((v) => (isRec(v) ? toFocus(v.label, v.box_2d) : undefined))
    .filter((f): f is Focus => !!f)
    .slice(0, MAX_PARTS);
}

/** Names and boxes the visible parts of a photo. One small cloud call; nothing is stored. */
export async function findParts(model: ModelLike, frame: Frame, opts: LookOptions = {}): Promise<Focus[]> {
  const text = await generate(model, imageThenText(frame, findPartsPrompt(MAX_PARTS)), opts);
  return parseFoundParts(text);
}

/** Something to find in a photo. */
export interface LocateItem {
  id: string;
  name: string;
}

/** Names sent to the locate call: duplicates get their "where" so the model can tell them apart. */
export function locateNames(items: (LocateItem & { where?: string })[]): string[] {
  const count = new Map<string, number>();
  for (const i of items) count.set(i.name.toLowerCase(), (count.get(i.name.toLowerCase()) ?? 0) + 1);
  return items.map((i) => ((count.get(i.name.toLowerCase()) ?? 0) > 1 && i.where ? `${i.name} (${i.where})` : i.name));
}

/** Maps the locate reply back to ids: by exact label first, then by the item's number. One box per id. */
export function parseLocate(text: string, items: LocateItem[], names = items.map((i) => i.name)): Record<string, Box> {
  const out: Record<string, Box> = {};
  let rows: unknown[] = [];
  try {
    rows = asArr(parseJsonObject(text).items);
  } catch {
    return out;
  }
  const byName = new Map(names.map((n, i) => [n.trim().toLowerCase(), i]));
  for (const r of rows) {
    if (!isRec(r)) continue;
    const box = parseBox(r.box_2d ?? r.box);
    if (!box) continue;
    const n = asInt(r.n);
    const idx = byName.get(asStr(r.label).toLowerCase()) ?? (n && n >= 1 && n <= items.length ? n - 1 : undefined);
    if (idx === undefined) continue;
    const id = items[idx].id;
    if (!out[id]) out[id] = box;
  }
  return out;
}

/** One small cloud call that boxes the named items in this photo. */
export async function locate(
  model: ModelLike,
  frame: Frame,
  items: (LocateItem & { where?: string })[],
  opts: LookOptions = {},
): Promise<Record<string, Box>> {
  if (!items.length) return {};
  const names = locateNames(items);
  const text = await generate(model, imageThenText(frame, locatePrompt(names)), opts);
  return parseLocate(text, items, names);
}

// Compile-time check that both still satisfy the contracts.
const _contractCheck: [FirstLookFn, LookAgainFn] = [firstLook, lookAgain];
void _contractCheck;
