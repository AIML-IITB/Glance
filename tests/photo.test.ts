import { describe, expect, it, vi } from 'vitest';
import { parseBox, parseSceneMap, parseSceneUpdate } from '../src/scene/look';
import { mergeUpdate } from '../src/scene/merge';
import { createSession, type SessionDeps } from '../src/guide/session';
import { shouldLook } from '../src/guide/shouldLook';
import { focusIds } from '../src/ui/render';
import type { SceneMap, SceneUpdate, Turn } from '../src/types';
import scene from './fixtures/scene.json';

const S = scene as unknown as SceneMap;

describe('parseBox', () => {
  it('accepts [ymin, xmin, ymax, xmax] in 0..1000', () => {
    expect(parseBox([100, 200, 300, 400])).toEqual([100, 200, 300, 400]);
    expect(parseBox(['10', '20', '30', '40'])).toEqual([10, 20, 30, 40]);
  });
  it('clamps, orders and rejects junk', () => {
    expect(parseBox([-5, 1200, 300, 900])).toEqual([0, 900, 300, 1000]);
    expect(parseBox([300, 400, 100, 200])).toEqual([100, 200, 300, 400]);
    for (const bad of [undefined, [], [1, 2, 3], [1, 2, 3, 'x'], 'box', [5, 5, 5, 5]]) expect(parseBox(bad)).toBeUndefined();
  });
});

describe('boxes in scene parsing', () => {
  it('keeps boxes on parts and fasteners, drops bad ones', () => {
    const m = parseSceneMap(JSON.stringify({
      device: 'phone',
      parts: [{ id: 'p1', name: 'SIM tray', where: 'left edge', purpose: 'holds SIM', box: [400, 0, 520, 60] },
              { id: 'p2', name: 'Port', where: 'bottom', purpose: 'charging', box: [] }],
      fasteners: [{ id: 'f1', type: 'Pentalobe screw', where: 'bottom', count: 2, box: [900, 400, 960, 600] }],
      steps: [], hazards: [], unsure: [],
    }), 'swap SIM');
    expect(m.parts[0].box).toEqual([400, 0, 520, 60]);
    expect(m.parts[1].box).toBeUndefined();
    expect(m.fasteners[0].box).toEqual([900, 400, 960, 600]);
  });

  it('parses focus and follows renamed ids', () => {
    const u = parseSceneUpdate(JSON.stringify({
      answer: 'That is the SIM tray.',
      addParts: [{ id: 'sim', name: 'SIM tray', where: 'left', purpose: 'SIM', box: [1, 2, 300, 400] }],
      updateParts: [{ id: 'p7', name: 'Port', where: 'bottom', purpose: 'charging', box: [500, 500, 600, 600] }],
      addFasteners: [], steps: [], unsure: [], focus: ['sim', 'p7', 'sim'],
    }));
    const simId = u.addParts[0].id;
    expect(simId).toMatch(/^p\d+$/);
    expect(u.focus).toEqual([simId, 'p7']);
    expect(u.updateParts[0].box).toEqual([500, 500, 600, 600]);
  });

  it('focus is optional', () => {
    expect(parseSceneUpdate('{"answer":"ok"}').focus).toBeUndefined();
  });

  it('mergeUpdate keeps an updated box', () => {
    const base = structuredClone(S);
    const id = base.parts[0].id;
    const u: SceneUpdate = { answer: '', addParts: [], updateParts: [{ ...base.parts[0], box: [10, 10, 50, 50] }], addFasteners: [], steps: [], unsure: [] };
    expect(mergeUpdate(base, u).parts.find((p) => p.id === id)?.box).toEqual([10, 10, 50, 50]);
  });
});

function setup(update: SceneUpdate) {
  const withBoxes = structuredClone(S);
  withBoxes.parts[0].box = [100, 100, 200, 200];
  const deps: SessionDeps = {
    camera: { start: async () => {}, stop: () => {}, active: true, capture: vi.fn(async () => ({ base64: 'QUJD', mimeType: 'image/jpeg' as const, width: 4, height: 3 })) },
    firstLook: vi.fn(async () => structuredClone(withBoxes)),
    lookAgain: vi.fn(async () => update),
    mergeUpdate,
    chunkScene: vi.fn(() => []),
    retriever: { mode: 'bm25', index: vi.fn(async () => {}), search: vi.fn(async () => []) },
    guide: vi.fn(async () => ({ reply: { action: 'need_look' as const, say: 'Show me the tray.' }, source: 'on_device' as const })),
    shouldLook,
    sceneModel: { generateContent: vi.fn() } as any,
    guideModel: { generateContent: vi.fn() } as any,
    speaker: { speaking: false, cancel() {}, say: async () => {} },
    settings: { lowScoreThreshold: 0.25, maxLooks: 12 },
  };
  return { deps, session: createSession(deps), firstPartId: withBoxes.parts[0].id };
}

describe('session.lastPhoto', () => {
  it('is null before the first look, then holds the first photo and its boxes', async () => {
    const { session, firstPartId } = setup({ answer: '', addParts: [], updateParts: [], addFasteners: [], steps: [], unsure: [] });
    expect(session.lastPhoto).toBeNull();
    await session.start(S.goal);
    expect(session.lastPhoto).toMatchObject({ reason: 'start', focus: [], frame: { base64: 'QUJD' } });
    expect(session.lastPhoto!.marks).toEqual([{ id: firstPartId, label: S.parts[0].name, kind: 'part', box: [100, 100, 200, 200] }]);
  });

  it('a look replaces it with the new photo, its boxes and the focus', async () => {
    const update: SceneUpdate = {
      answer: 'That is the SIM tray.',
      addParts: [{ id: 'p90', name: 'SIM tray', where: 'left', purpose: 'SIM', box: [10, 20, 30, 40] }],
      updateParts: [], addFasteners: [{ id: 'f90', type: 'Ejector hole', where: 'left', count: 1, box: [12, 5, 18, 9] }],
      steps: [], unsure: [], focus: ['p90'],
    };
    const { session } = setup(update);
    await session.start(S.goal);
    const first = session.lastPhoto!.at;
    await session.ask('is this the SIM tray');
    await session.takeLook();
    const p = session.lastPhoto!;
    expect(p.reason).toBe('model_asked');
    expect(p.at).toBeGreaterThanOrEqual(first);
    expect(p.focus).toEqual(['p90']);
    expect(p.marks.map((m) => [m.id, m.kind])).toEqual([['p90', 'part'], ['f90', 'fastener']]);
  });
});

describe('focusIds', () => {
  const photo = {
    frame: { base64: '', mimeType: 'image/jpeg' as const, width: 1, height: 1 }, at: 1, reason: 'model_asked' as const,
    marks: [{ id: 'p1', label: 'Port', kind: 'part' as const, box: [1, 1, 9, 9] as [number, number, number, number] },
            { id: 'f2', label: 'Screw', kind: 'fastener' as const, box: [1, 1, 9, 9] as [number, number, number, number] }],
    focus: ['p1'],
  };
  const turn = (t: Partial<Turn>): Turn => ({ at: 0, heard: 'q', said: 's', action: 'answer', source: 'on_device', chunkIds: [], ms: 0, ...t });

  it('uses the cloud focus right after a look', () => {
    expect(focusIds(photo, [turn({ look: { reason: 'model_asked', ms: 1, ok: true } })])).toEqual(['p1']);
  });
  it('after a local reply, highlights the mark the question names', () => {
    const p = { ...photo, marks: [
      { id: 'p1', label: 'Phone body', kind: 'part' as const, box: [1, 1, 9, 9] as [number, number, number, number] },
      { id: 'p2', label: 'USB-C charging port', kind: 'part' as const, box: [1, 1, 9, 9] as [number, number, number, number] },
      { id: 'f1', label: 'Pentalobe screws', kind: 'fastener' as const, box: [1, 1, 9, 9] as [number, number, number, number] },
    ] };
    // Nano's notes ranked the phone body first; the question names the port.
    expect(focusIds(p, [turn({ heard: 'where is the charging port on this phone?', chunkIds: ['part:p1', 'part:p2'] })])).toEqual(['p2']);
    expect(focusIds(p, [turn({ heard: 'which pentalobe screws do I undo', chunkIds: ['step:2'] })])).toEqual(['f1']);
  });
  it("falls back to Nano's top note only when it is a part on this photo", () => {
    expect(focusIds(photo, [turn({ heard: 'what next', chunkIds: ['fastener:f2', 'part:p1'] })])).toEqual(['f2']);
    expect(focusIds(photo, [turn({ heard: 'what next', chunkIds: ['step:2', 'part:p1'] })])).toEqual([]);
    expect(focusIds(photo, [turn({ heard: 'is it safe', chunkIds: ['hazard:0'] })])).toEqual([]);
  });
  it('a vague word alone does not pick a box', () => {
    expect(focusIds(photo, [turn({ heard: 'which screw', chunkIds: ['step:1'] })])).toEqual([]);
  });
  it('nothing without a photo', () => {
    expect(focusIds(null, [])).toEqual([]);
  });
});
