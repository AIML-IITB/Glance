// Cloud looks: image first, then text; defensive parsing; retry on 429 / network errors.
import type { FirstLookFn, LookAgainFn, ModelLike, ModelPart } from '../contracts';
import type { Fastener, Focus, Frame, Part, SceneMap, SceneUpdate, Step, StepKind } from '../types';
import { firstLookPrompt, lookAgainPrompt } from './prompt';

export interface LookOptions {
  /** Waits between retries in ms. Default 3s, 8s, 20s. */
  backoffMs?: number[];
  /** Injectable for tests. */
  sleep?: (ms: number) => Promise<void>;
}

export const DEFAULT_BACKOFF_MS = [3000, 8000, 20000];

function isRetryable(err: unknown): boolean {
  const e = err as { status?: number; code?: string | number; message?: string };
  if (e?.status === 429 || e?.status === 503 || e?.code === 429) return true;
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

/** Makes ids unique within the list; blank, malformed or duplicate ids get the next free number. */
function uniquify<T extends { id: string }>(items: T[], prefix: string): T[] {
  const used = new Set<string>();
  const re = new RegExp('^' + prefix + '(\\d+)$');
  const nums = items.map((i) => i.id.match(re)).filter((m): m is RegExpMatchArray => !!m).map((m) => Number(m[1]));
  let next = Math.max(0, ...nums) + 1;
  return items.map((it) => {
    let id = it.id;
    if (!re.test(id) || used.has(id)) {
      while (used.has(prefix + next)) next++;
      id = prefix + next++;
    }
    used.add(id);
    return { ...it, id };
  });
}

function parseParts(raw: unknown): Part[] {
  const out: Part[] = [];
  for (const r of asArr(raw)) {
    if (!isRec(r)) continue;
    const name = asStr(r.name);
    if (!name) continue;
    out.push({ id: asStr(r.id), name, where: asStr(r.where), purpose: asStr(r.purpose) });
  }
  return uniquify(out, 'p');
}

function parseFasteners(raw: unknown): Fastener[] {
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
    out.push(f);
  }
  return uniquify(out, 'f');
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

const KINDS: StepKind[] = ['action', 'location', 'inspection'];
/** Unknown or missing kinds count as an action, the most common step. */
export const asKind = (v: unknown): StepKind => (KINDS.includes(v as StepKind) ? (v as StepKind) : 'action');

/** A valid 0..1000 box with min < max, or undefined. */
function parseFocus(v: unknown): Focus | undefined {
  if (!isRec(v)) return undefined;
  const label = asStr(v.label);
  const b = asArr(v.box).map((x) => asInt(x));
  if (!label || b.length !== 4 || b.some((x) => x === undefined || x < 0 || x > 1000)) return undefined;
  const [y0, x0, y1, x1] = b as number[];
  if (y0 >= y1 || x0 >= x1) return undefined;
  return { label, box: [y0, x0, y1, x1] };
}

function newId(): string {
  return 'scene-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 7);
}

export function parseSceneMap(text: string, goal: string): SceneMap {
  const o = parseJsonObject(text);
  const parts = parseParts(o.parts);
  const fasteners = parseFasteners(o.fasteners);
  const partIds = new Set(parts.map((p) => p.id));
  const fastenerIds = new Set(fasteners.map((f) => f.id));
  for (const f of fasteners) if (f.partId && !partIds.has(f.partId)) delete f.partId;
  const steps = parseSteps(o.steps).map((s) => ({
    ...s,
    partIds: s.partIds.filter((id) => partIds.has(id)),
    fastenerIds: s.fastenerIds.filter((id) => fastenerIds.has(id)),
  }));
  return {
    id: newId(),
    goal: goal.trim() || asStr(o.goal),
    device: asStr(o.device) || 'Unknown device',
    parts,
    fasteners,
    steps,
    hazards: asStrArr(o.hazards),
    unsure: asStrArr(o.unsure),
    version: 1,
    createdAt: Date.now(),
  };
}

const NO_ANSWER = "I couldn't tell from that picture. Can you show it again?";

export function parseSceneUpdate(text: string): SceneUpdate {
  const o = parseJsonObject(text);
  const update: SceneUpdate = {
    answer: asStr(o.answer) || NO_ANSWER,
    addParts: parseParts(o.addParts),
    updateParts: asArr(o.updateParts).filter(isRec)
      .map((r) => ({ id: asStr(r.id), name: asStr(r.name), where: asStr(r.where), purpose: asStr(r.purpose) }))
      .filter((p) => p.id),
    addFasteners: parseFasteners(o.addFasteners),
    steps: parseSteps(o.steps),
    unsure: asStrArr(o.unsure),
  };
  const from = asInt(o.replaceStepsFrom);
  if (from !== undefined && from >= 1) update.replaceStepsFrom = from;
  const cur = asInt(o.currentStep);
  if (cur !== undefined && cur >= 1) update.currentStep = cur;
  const focus = parseFocus(o.focus);
  if (focus) update.focus = focus;
  return update;
}

export const firstLook: FirstLookFn = async (model, frame, goal, opts?: LookOptions) => {
  const text = await generate(model, imageThenText(frame, firstLookPrompt(goal)), opts ?? {});
  return parseSceneMap(text, goal);
};

export const lookAgain: LookAgainFn = async (model, frame, ctx, opts?: LookOptions) => {
  const text = await generate(model, imageThenText(frame, lookAgainPrompt(ctx)), opts ?? {});
  return parseSceneUpdate(text);
};
