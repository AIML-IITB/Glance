import type { Chunk, Fastener, Part, SceneMap, Step } from '../types';
import type { ChunkSceneFn } from '../contracts';
import { activeNotes, chosenOf, partsInUse } from '../guide/focus';

const sentence = (s: string) => {
  const t = s.trim();
  return !t || /[.!?]$/.test(t) ? t : t + '.';
};

const join = (names: string[]) =>
  names.length <= 1 ? names.join('') : names.slice(0, -1).join(', ') + ' and ' + names[names.length - 1];

function fastenerLabel(f: Fastener): string {
  return [f.type, f.size].filter(Boolean).join(' ');
}

/** Pure: Scene Map -> self-contained chunks (names, never bare ids). */
export const chunkScene: ChunkSceneFn = (scene: SceneMap): Chunk[] => {
  const parts = new Map<string, Part>(scene.parts.map((p) => [p.id, p]));
  const fasteners = new Map<string, Fastener>(scene.fasteners.map((f) => [f.id, f]));
  const partName = (id: string) => parts.get(id)?.name;
  const fastenerName = (id: string) => {
    const f = fasteners.get(id);
    return f ? fastenerLabel(f) : undefined;
  };
  const chunks: Chunk[] = [];

  chunks.push({
    id: 'device',
    kind: 'device',
    ref: 'device',
    text:
      `Overview of the job. Device: ${scene.device}. Goal: ${sentence(scene.goal)} ` +
      `What we are doing: the job has ${scene.steps.length} step${scene.steps.length === 1 ? '' : 's'} in total.` +
      itemsLine(scene),
  });

  const stepsUsing = (pred: (s: Step) => boolean) => scene.steps.filter(pred).map((s) => s.n);
  const stepsText = (ns: number[]) =>
    ns.length ? ` Used in step${ns.length > 1 ? 's' : ''} ${join(ns.map(String))}.` : '';

  for (const s of scene.steps) {
    const pn = s.partIds.map(partName).filter((x): x is string => !!x);
    const fn = s.fastenerIds.map(fastenerName).filter((x): x is string => !!x);
    let t = `Step ${s.n} of ${scene.steps.length}: ${sentence(s.instruction)}`;
    if (pn.length) t += ` Parts: ${join(pn)}.`;
    if (fn.length) t += ` Screws and fasteners: ${join(fn)}.`;
    if (s.warning) t += ` Warning: ${sentence(s.warning)}`;
    t += ` Done when: ${sentence(s.doneWhen)}`;
    chunks.push({ id: `step:${s.n}`, kind: 'step', ref: String(s.n), text: t });
  }

  // With several similar items, only the chosen one's parts (and shared ones): another item's are left out.
  for (const p of partsInUse(scene)) {
    const heldBy = scene.fasteners
      .filter((f) => f.partId === p.id)
      .map((f) => `${f.count} x ${fastenerLabel(f)}`);
    let t = `Part: ${p.name}. Location: ${sentence(p.where)} Purpose: ${sentence(p.purpose)}`;
    if (heldBy.length) t += ` Held by ${join(heldBy)}.`;
    t += stepsText(stepsUsing((s) => s.partIds.includes(p.id)));
    chunks.push({ id: `part:${p.id}`, kind: 'part', ref: p.id, text: t });
  }

  for (const f of scene.fasteners) {
    const holds = f.partId ? partName(f.partId) : undefined;
    let t = `Fastener: ${fastenerLabel(f)}, ${f.count} of them. Location: ${sentence(f.where)}`;
    if (holds) t += ` It holds the ${holds}.`;
    t += stepsText(stepsUsing((s) => s.fastenerIds.includes(f.id)));
    chunks.push({ id: `fastener:${f.id}`, kind: 'fastener', ref: f.id, text: t });
  }

  scene.hazards.forEach((h, i) =>
    chunks.push({ id: `hazard:${i}`, kind: 'hazard', ref: String(i), text: `Safety hazard: ${sentence(h)}` }),
  );

  // The cloud's teaching notes: likely questions answered ahead, so the device can answer them itself.
  activeNotes(scene).forEach((n, i) =>
    chunks.push({ id: `note:${i}`, kind: 'note', ref: String(i), text: `Question: ${sentence(n.q)} Answer: ${sentence(n.a)}` }),
  );

  return chunks;
};

/** With several similar items in the photo: which ones, and which one the steps are for (from apratim-ui). */
export function itemsLine(scene: SceneMap): string {
  const c = chosenOf(scene);
  if (!c || !scene.choices) return '';
  const all = scene.choices.map((x) => `${x.label} (${x.tell})`).join('; ');
  return ` The picture shows several similar items: ${all}. ` +
    (scene.chosenByUser ? `The user is using the ${c.label}; these steps are for it.` : `The user has not said which one yet; these steps are for the ${c.label}.`);
}
