// Pure merge of a SceneUpdate into a SceneMap.
import type { MergeUpdateFn } from '../contracts';
import type { Fastener, Part, SceneMap, Step } from '../types';

function uniqueId(prefix: string, wanted: string, used: Set<string>): string {
  if (wanted && !used.has(wanted)) return wanted;
  let n = 1;
  for (const id of used) {
    const m = id.match(/^([a-z]+)(\d+)$/);
    if (m && m[1] === prefix) n = Math.max(n, Number(m[2]) + 1);
  }
  while (used.has(`${prefix}${n}`)) n++;
  return `${prefix}${n}`;
}

export const mergeUpdate: MergeUpdateFn = (scene, update) => {
  const parts: Part[] = scene.parts.map((p) => ({ ...p }));
  const fasteners: Fastener[] = scene.fasteners.map((f) => ({ ...f }));
  const copyStep = (s: Step): Step => ({ ...s, partIds: [...s.partIds], fastenerIds: [...s.fastenerIds] });
  const partIds = new Set(parts.map((p) => p.id));
  const fastenerIds = new Set(fasteners.map((f) => f.id));
  const partRemap = new Map<string, string>();
  const fastRemap = new Map<string, string>();

  for (const u of update.updateParts ?? []) {
    const i = parts.findIndex((p) => p.id === u.id);
    if (i >= 0) {
      parts[i] = { ...parts[i], name: u.name || parts[i].name, where: u.where || parts[i].where, purpose: u.purpose || parts[i].purpose };
      if (u.box) parts[i].box = [...u.box]; // the newest photo's box
    }
  }
  for (const p of update.addParts ?? []) {
    const id = uniqueId('p', p.id, partIds);
    if (id !== p.id) partRemap.set(p.id, id);
    partIds.add(id);
    parts.push({ ...p, id });
  }
  for (const f of update.addFasteners ?? []) {
    const id = uniqueId('f', f.id, fastenerIds);
    if (id !== f.id) fastRemap.set(f.id, id);
    fastenerIds.add(id);
    fasteners.push({ ...f, id, partId: f.partId ? (partRemap.get(f.partId) ?? f.partId) : f.partId });
  }

  // New steps: follow renamed ids, drop refs to ids that exist nowhere in the merged scene.
  const newSteps: Step[] = (update.steps ?? []).map((s) => ({
    ...s,
    partIds: [...new Set((s.partIds ?? []).map((id) => partRemap.get(id) ?? id))].filter((id) => partIds.has(id)),
    fastenerIds: [...new Set((s.fastenerIds ?? []).map((id) => fastRemap.get(id) ?? id))].filter((id) => fastenerIds.has(id)),
  }));
  let steps: Step[];
  const from = update.replaceStepsFrom;
  // A replace with no replacement steps would wipe the rest of the plan; treat it as a no-op.
  if (from !== undefined && from >= 1 && newSteps.length) {
    steps = [...scene.steps.filter((s) => s.n < from).map(copyStep), ...newSteps];
  } else {
    steps = [...scene.steps.map(copyStep), ...newSteps];
  }
  steps = steps.map((s, i) => ({ ...s, n: i + 1 }));

  return {
    ...scene,
    parts,
    fasteners,
    steps,
    hazards: [...scene.hazards],
    unsure: [...new Set([...scene.unsure, ...(update.unsure ?? [])])],
    ...mergeNotes(scene.notes, update.notes),
    device: update.device?.trim() || scene.device,
    version: scene.version + 1,
  };
};

export const MAX_KEPT_NOTES = 40;

/** Newer answers replace older ones for the same question; the newest notes are kept, up to a cap. */
function mergeNotes(old: SceneMap['notes'], add: SceneMap['notes']): { notes?: SceneMap['notes'] } {
  if (!old?.length && !add?.length) return {};
  const byQ = new Map((old ?? []).map((n) => [n.q.toLowerCase(), n]));
  for (const n of add ?? []) {
    byQ.delete(n.q.toLowerCase());
    byQ.set(n.q.toLowerCase(), n);
  }
  return { notes: [...byQ.values()].slice(-MAX_KEPT_NOTES) };
}
