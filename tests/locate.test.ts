import { describe, expect, it, vi } from 'vitest';
import { locate, locateNames, parseLocate } from '../src/scene/look';
import { locatePrompt } from '../src/scene/prompt';
import { mergeUpdate } from '../src/scene/merge';
import { createSession, type SessionDeps } from '../src/guide/session';
import { shouldLook } from '../src/guide/shouldLook';
import type { Box, SceneMap, SceneUpdate } from '../src/types';
import scene from './fixtures/scene.json';

const S = scene as unknown as SceneMap;
const items = [{ id: 'p1', name: 'crown' }, { id: 'p2', name: 'upper pusher' }, { id: 'f1', name: 'strap pin' }];

describe('parseLocate', () => {
  it('maps by exact label first, then by number', () => {
    const text = JSON.stringify({ items: [
      { n: 2, label: 'crown', box_2d: [425, 595, 501, 622] },      // label wins over a wrong n
      { n: 2, label: 'the top button', box_2d: [252, 560, 310, 590] }, // unknown label: use n
    ] });
    expect(parseLocate(text, items)).toEqual({ p1: [425, 595, 501, 622], p2: [252, 560, 310, 590] });
  });
  it('keeps the first box per id and drops junk', () => {
    const text = JSON.stringify({ items: [
      { n: 1, label: 'crown', box_2d: [1, 1, 50, 50] }, { n: 1, label: 'crown', box_2d: [60, 60, 90, 90] },
      { n: 9, label: 'ghost', box_2d: [1, 1, 5, 5] }, { n: 3, label: 'strap pin', box_2d: [] }, 'x',
    ] });
    expect(parseLocate(text, items)).toEqual({ p1: [1, 1, 50, 50] });
    expect(parseLocate('not json', items)).toEqual({});
  });
  it('matches labels sent with a "where" for duplicate names', () => {
    const dup = [{ id: 'f1', name: 'Phillips screw', where: 'left' }, { id: 'f2', name: 'Phillips screw', where: 'right' }];
    const names = locateNames(dup);
    expect(names).toEqual(['Phillips screw (left)', 'Phillips screw (right)']);
    expect(parseLocate(JSON.stringify({ items: [{ n: 0, label: 'Phillips screw (right)', box_2d: [1, 2, 3, 4] }] }), dup, names)).toEqual({ f2: [1, 2, 3, 4] });
  });
});

describe('locate', () => {
  it('sends the photo then a numbered list, and skips the call when there is nothing to find', async () => {
    const model = { generateContent: vi.fn(async () => ({ response: { text: () => '{"items":[{"n":1,"label":"crown","box_2d":[1,2,3,4]}]}' } })) };
    expect(await locate(model as any, { base64: 'QUJD', mimeType: 'image/jpeg', width: 1, height: 1 }, items)).toEqual({ p1: [1, 2, 3, 4] });
    const parts = (model.generateContent.mock.calls[0] as any)[0];
    expect(parts[0].inlineData.data).toBe('QUJD');
    expect(parts[1].text).toBe(locatePrompt(['crown', 'upper pusher', 'strap pin']));
    expect(parts[1].text).toContain('2. "upper pusher"');
    expect(await locate(model as any, { base64: '', mimeType: 'image/jpeg', width: 1, height: 1 }, [])).toEqual({});
    expect(model.generateContent).toHaveBeenCalledOnce();
  });
});

// After the merge with ui-talk-screen: the first photo is boxed by findParts on the loading screen (goal-free), so
// locate runs after a look again, on the look's highlights (by label) plus the parts and fasteners of the current and
// next step (by their known names).
function setup(update: SceneUpdate, locateImpl: SessionDeps['locate']) {
  const notified = vi.fn();
  const deps: SessionDeps = {
    camera: { start: async () => {}, stop: () => {}, active: true, capture: vi.fn(async () => ({ base64: 'QUJD', mimeType: 'image/jpeg' as const, width: 4, height: 3 })) },
    firstLook: vi.fn(async () => structuredClone(S)),
    lookAgain: vi.fn(async () => update),
    mergeUpdate,
    chunkScene: vi.fn(() => []),
    retriever: { mode: 'bm25', index: vi.fn(async () => {}), search: vi.fn(async () => []) },
    guide: vi.fn(async () => ({ reply: { action: 'answer' as const, say: 'Here.', kind: 'location' as const }, source: 'on_device' as const })),
    shouldLook,
    sceneModel: { generateContent: vi.fn() } as any,
    guideModel: { generateContent: vi.fn() } as any,
    speaker: { speaking: false, cancel() {}, say: async () => {} },
    settings: { lowScoreThreshold: 0.25, maxLooks: 12 },
    onUpdate: notified,
    locate: locateImpl,
  };
  return { deps, session: createSession(deps), notified };
}
const crownLook: SceneUpdate = {
  answer: "It's the crown, highlighted.", addParts: [], updateParts: [], addFasteners: [], steps: [], unsure: [],
  highlights: [{ label: 'crown', box: [252, 560, 310, 590] }], // the look's own box: on the wrong button
};
// Parts and fasteners of steps 1 and 2 (the current and next step), by id.
const nearIds = S.steps.filter((x) => x.n === 1 || x.n === 2).flatMap((x) => [...x.partIds, ...x.fastenerIds]);

describe('session boxes from locate', () => {
  // From apratim-ui: right after the first look, the plan's own parts are boxed by name (ids), in the background.
  it("the first look boxes the plan's parts by name", async () => {
    const loc = vi.fn(async (_f: unknown, its: { id: string }[]) => Object.fromEntries(its.map((i) => [i.id, [1, 1, 50, 50] as Box])));
    const { session } = setup(crownLook, loc);
    await session.start(S.goal);
    await session.whenBoxed();
    expect(loc).toHaveBeenCalledOnce();
    const sent = (loc.mock.calls[0][1] as { id: string }[]).map((i) => i.id);
    for (const id of nearIds) expect(sent).toContain(id); // this step and the next first
    expect(sent.slice(0, nearIds.length).sort()).toEqual([...new Set(nearIds)].sort());
    expect(session.lastPhoto!.marks.length).toBeGreaterThan(0);
    expect(session.lastPhoto!.marks.every((m) => m.id)).toBe(true);
    expect(session.lastPhoto!.locating).toBe(false);
  });

  it("replaces the look's highlight boxes with the located ones, in the background", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const loc = vi.fn(async (_f: unknown, its: { id: string }[]) => { await gate; return { [its[0].id]: [425, 595, 501, 622] as Box }; });
    const { session, notified } = setup(crownLook, loc);
    await session.start(S.goal);
    const t = await session.ask('where is the crown'); // a location question: the last photo is re-sent
    expect(t?.look).toMatchObject({ ok: true, reusedPhoto: true });
    expect(session.lastPhoto!.locating).toBe(true);
    expect(t!.highlights).toEqual([]); // no wrong box shown meanwhile
    // The look's own locate call (the first look's call boxes the plan).
    const sent = loc.mock.calls.map((c) => c[1] as { id: string; name: string }[]).find((its) => its.some((i) => i.name === 'crown'))!;
    expect(sent[0]).toMatchObject({ name: 'crown' });
    for (const id of nearIds) expect(sent.map((i) => i.id)).toContain(id);
    notified.mockClear();
    release();
    await session.whenBoxed();
    expect(session.lastPhoto!.locating).toBe(false);
    expect(t!.highlights).toEqual([{ label: 'crown', box: [425, 595, 501, 622] }]);
    expect(notified).toHaveBeenCalled();
  });

  it("falls back to the look's own boxes if locate fails", async () => {
    const { session } = setup(crownLook, vi.fn(async () => { throw new Error('429'); }));
    await session.start(S.goal);
    const t = await session.ask('where is the crown');
    await session.whenBoxed();
    expect(t!.highlights).toEqual(crownLook.highlights);
  });

  it('keeps the step parts it found for the on-device highlight', async () => {
    const loc = vi.fn(async (_f: unknown, its: { id: string }[]) => Object.fromEntries(its.map((i) => [i.id, [1, 1, 50, 50] as Box])));
    const { session } = setup(crownLook, loc);
    await session.start(S.goal);
    await session.lookNow();
    await session.whenBoxed();
    const names = session.lastPhoto!.marks.map((m) => m.label);
    expect(names).toContain(S.parts.find((p) => p.id === nearIds.find((id) => id.startsWith('p')))!.name);
    // The look's highlight joins them too, so a follow-up ("how do I pull it?") can mark it (from apratim-ui).
    expect(names).toContain('crown');
  });
});
