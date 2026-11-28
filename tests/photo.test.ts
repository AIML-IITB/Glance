import { describe, expect, it, vi } from 'vitest';
import { parseBox, parseSceneMap, parseSceneUpdate } from '../src/scene/look';
import { mergeUpdate } from '../src/scene/merge';
import { createSession, type SessionDeps } from '../src/guide/session';
import { shouldLook } from '../src/guide/shouldLook';
import { pickMarks } from '../src/guide/focus';
import type { Focus, SceneMap, SceneUpdate } from '../src/types';
import scene from './fixtures/scene.json';

const S = scene as unknown as SceneMap;
/** The first mark picked on the device after an answer (src/guide/focus.ts, was localFocus), or null. */
const localFocus = (marks: Focus[], heard: string, said: string) => pickMarks({ scene: S, marks, heard, said })[0] ?? null;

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

// After the merge with ui-talk-screen: the session keeps the last photo for reuse ({ frame, at, step, marks,
// locating }); boxes the cloud draws come back as `highlights` ({ label, box }) on the turn, not as part ids.
function setup(update: SceneUpdate) {
  let n = 0;
  const deps: SessionDeps = {
    camera: { start: async () => {}, stop: () => {}, active: true, capture: vi.fn(async () => ({ base64: n++ ? 'REVG' : 'QUJD', mimeType: 'image/jpeg' as const, width: 4, height: 3 })) },
    firstLook: vi.fn(async () => structuredClone(S)),
    lookAgain: vi.fn(async () => update),
    mergeUpdate,
    chunkScene: vi.fn(() => []),
    retriever: { mode: 'bm25', index: vi.fn(async () => {}), search: vi.fn(async () => []) },
    guide: vi.fn(async () => ({ reply: { action: 'need_look' as const, say: 'Let me check.' }, source: 'on_device' as const })),
    shouldLook,
    sceneModel: { generateContent: vi.fn() } as any,
    guideModel: { generateContent: vi.fn() } as any,
    speaker: { speaking: false, cancel() {}, say: async () => {} },
    settings: { lowScoreThreshold: 0.25, maxLooks: 12 },
  };
  return { deps, session: createSession(deps) };
}

describe('session.lastPhoto', () => {
  it('is null before the first look, then holds the first photo', async () => {
    const { session } = setup({ answer: '', addParts: [], updateParts: [], addFasteners: [], steps: [], unsure: [] });
    expect(session.lastPhoto).toBeNull();
    await session.start(S.goal);
    expect(session.lastPhoto).toMatchObject({ step: 1, frame: { base64: 'QUJD' }, marks: [], locating: false });
  });

  it('a new photo replaces it, and the cloud\'s boxes come back as the turn\'s highlights', async () => {
    const update: SceneUpdate = {
      answer: 'That is the SIM tray.',
      addParts: [{ id: 'p90', name: 'SIM tray', where: 'left', purpose: 'SIM' }],
      updateParts: [], addFasteners: [], steps: [], unsure: [],
      highlights: [{ label: 'SIM tray', box: [10, 20, 30, 40] }],
    };
    const { session } = setup(update);
    await session.start(S.goal);
    const first = session.lastPhoto!.at;
    const t = await session.lookNow(); // the camera button: always a new photo
    expect(session.lastPhoto!.frame.base64).toBe('REVG');
    expect(session.lastPhoto!.at).toBeGreaterThanOrEqual(first);
    expect(t?.highlights).toEqual([{ label: 'SIM tray', box: [10, 20, 30, 40] }]);
  });
});

// focusIds (src/ui/render.ts on origin/apratim) became localFocus (src/ui/local-focus.ts) on ui-talk-screen: it works
// on the labelled boxes of the photo instead of part ids. The cases that still apply:
describe('local highlight after an on-device reply (was focusIds)', () => {
  const box: Focus['box'] = [1, 1, 9, 9];
  const marks: Focus[] = [{ label: 'Phone body', box }, { label: 'USB-C charging port', box }, { label: 'Pentalobe screws', box }];
  it('highlights the mark the question names', () => {
    expect(localFocus(marks, 'where is the charging port on this phone?', '')?.label).toBe('USB-C charging port');
    expect(localFocus(marks, 'which pentalobe screws do I undo', '')?.label).toBe('Pentalobe screws');
  });
  it('a vague word alone does not pick a box', () => {
    expect(localFocus([{ label: 'Port', box }, { label: 'Screw', box }], 'which screw', '')).toBeNull();
  });
  it('nothing without marks', () => {
    expect(localFocus([], 'where is the port', '')).toBeNull();
  });
});
