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

function setup(update: SceneUpdate, locateImpl: SessionDeps['locate']) {
  const first = structuredClone(S);
  first.parts[0].box = [100, 100, 200, 200]; // the look's own (possibly wrong) box
  const notified = vi.fn();
  const deps: SessionDeps = {
    camera: { start: async () => {}, stop: () => {}, active: true, capture: vi.fn(async () => ({ base64: 'QUJD', mimeType: 'image/jpeg' as const, width: 4, height: 3 })) },
    firstLook: vi.fn(async () => structuredClone(first)),
    lookAgain: vi.fn(async () => update),
    mergeUpdate,
    chunkScene: vi.fn(() => []),
    retriever: { mode: 'bm25', index: vi.fn(async () => {}), search: vi.fn(async () => []) },
    guide: vi.fn(async () => ({ reply: { action: 'need_look' as const, say: 'Show me.' }, source: 'on_device' as const })),
    shouldLook,
    sceneModel: { generateContent: vi.fn() } as any,
    guideModel: { generateContent: vi.fn() } as any,
    speaker: { speaking: false, cancel() {}, say: async () => {} },
    settings: { lowScoreThreshold: 0.25, maxLooks: 12 },
    onUpdate: notified,
    locate: locateImpl,
  };
  return { deps, session: createSession(deps), notified, firstId: first.parts[0].id };
}
const empty: SceneUpdate = { answer: '', addParts: [], updateParts: [], addFasteners: [], steps: [], unsure: [] };

describe('session boxes from locate', () => {
  it('replaces the look\'s boxes with the located ones, in the background', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const loc = vi.fn(async (_f, its: { id: string }[]) => { await gate; return { [its[0].id]: [5, 5, 50, 50] as Box }; });
    const { session, firstId, notified } = setup(empty, loc);
    await session.start(S.goal); // does not wait for the boxes
    expect(session.lastPhoto!.locating).toBe(true);
    expect(session.lastPhoto!.marks).toEqual([]); // no wrong box shown meanwhile
    const sent = loc.mock.calls[0][1];
    expect(sent.length).toBe(S.parts.length + S.fasteners.length);
    release();
    await session.whenBoxed();
    expect(session.lastPhoto!.locating).toBe(false);
    expect(session.lastPhoto!.marks).toEqual([{ id: firstId, label: S.parts[0].name, kind: 'part', box: [5, 5, 50, 50] }]);
    expect(notified).toHaveBeenCalled();
  });

  it('falls back to the look\'s own boxes if locate fails', async () => {
    const { session, firstId } = setup(empty, vi.fn(async () => { throw new Error('429'); }));
    await session.start(S.goal);
    await session.whenBoxed();
    expect(session.lastPhoto!.marks.map((m) => [m.id, m.box])).toEqual([[firstId, [100, 100, 200, 200]]]);
  });

  it('after a look again, asks for the focus item first', async () => {
    const update: SceneUpdate = {
      ...empty, answer: 'That is the crown.', focus: ['p91'],
      addParts: [{ id: 'p90', name: 'upper pusher', where: 'right', purpose: 'chrono' }, { id: 'p91', name: 'crown', where: 'right', purpose: 'set time', box: [1, 1, 9, 9] }],
    };
    const loc = vi.fn(async () => ({ p91: [425, 595, 501, 622] as Box }));
    const { session } = setup(update, loc);
    await session.start(S.goal);
    await session.whenBoxed();
    await session.ask('where is the crown');
    await session.takeLook();
    await session.whenBoxed();
    const sent = (loc.mock.calls.at(-1) as any)[1].map((i: { id: string }) => i.id);
    expect(sent.slice(0, 2)).toEqual(['p91', 'p90']);
    // plus the parts of the current and next step, by their known names (e.g. the safety pin)
    const near = S.steps.filter((x) => x.n === 1 || x.n === 2).flatMap((x) => [...x.partIds, ...x.fastenerIds]);
    for (const id of near) expect(sent).toContain(id);
    expect(session.lastPhoto!.marks).toEqual([{ id: 'p91', label: 'crown', kind: 'part', box: [425, 595, 501, 622] }]);
    expect(session.lastPhoto!.focus).toEqual(['p91']);
  });
});
