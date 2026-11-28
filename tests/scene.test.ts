import { describe, expect, it, vi } from 'vitest';
import scene from './fixtures/scene.json';
import { firstLook, lookAgain, parseJsonObject, parseSceneMap, parseSceneUpdate } from '../src/scene/look';
import { mergeUpdate } from '../src/scene/merge';
import { lookAgainPrompt, summarizeScene } from '../src/scene/prompt';
import type { Frame, SceneMap, SceneUpdate } from '../src/types';

const S = scene as unknown as SceneMap;
const frame: Frame = { base64: 'abc', mimeType: 'image/jpeg', width: 2, height: 2 };
const model = (...texts: (string | Error)[]) => ({
  generateContent: vi.fn(async () => {
    const t = texts.shift()!;
    if (t instanceof Error) throw t;
    return { response: { text: () => t } };
  }),
});
const emptyUpdate = (u: Partial<SceneUpdate> = {}): SceneUpdate =>
  ({ answer: 'ok', addParts: [], updateParts: [], addFasteners: [], steps: [], unsure: [], ...u });

describe('parseJsonObject', () => {
  it('handles plain, fenced and wrapped JSON', () => {
    expect(parseJsonObject('{"a":1}')).toEqual({ a: 1 });
    expect(parseJsonObject('```json\n{"a":1}\n```')).toEqual({ a: 1 });
    expect(parseJsonObject('Here you go: {"a":1} thanks')).toEqual({ a: 1 });
  });
  it('throws on junk', () => {
    expect(() => parseJsonObject('no json here')).toThrow();
    expect(() => parseJsonObject('[1,2]')).toThrow();
  });
});

describe('parseSceneMap', () => {
  it('parses a full scene and adds id, version, createdAt', () => {
    const { id, version, createdAt, ...body } = S;
    const m = parseSceneMap(JSON.stringify(body), S.goal);
    expect(m.parts).toHaveLength(S.parts.length);
    expect(m.steps).toHaveLength(S.steps.length);
    expect(m.version).toBe(1);
    expect(m.id).toMatch(/^scene-/);
    expect(m.steps[0].partIds).toEqual(S.steps[0].partIds);
  });
  it('fills defaults and drops broken items', () => {
    const m = parseSceneMap(JSON.stringify({
      parts: [{ id: 'p1', name: 'SSD' }, { name: '' }, 'junk'],
      fasteners: [{ id: 'f1', type: 'Torx T5', count: '3', partId: 'p9' }],
      steps: [{ n: 2, instruction: 'Second' }, { n: 1, instruction: 'First', partIds: ['p1', 'p404'] }],
    }), 'swap the SSD');
    expect(m.parts.map((p) => p.name)).toEqual(['SSD']);
    expect(m.fasteners[0].count).toBe(3);
    expect(m.fasteners[0].partId).toBeUndefined();
    expect(m.steps.map((s) => s.instruction)).toEqual(['First', 'Second']);
    expect(m.steps[0].partIds).toEqual(['p1']);
    expect(m.steps[1].doneWhen).toBeTruthy();
    expect(m.device).toBe('Unknown device');
    expect(m.hazards).toEqual([]);
  });
  it('gives duplicate ids a new unique id', () => {
    const m = parseSceneMap(JSON.stringify({ parts: [{ id: 'p1', name: 'A' }, { id: 'p1', name: 'B' }] }), 'g');
    expect(new Set(m.parts.map((p) => p.id)).size).toBe(2);
  });
});

describe('parseSceneUpdate', () => {
  it('treats 0 as "not set" for replaceStepsFrom and currentStep', () => {
    const u = parseSceneUpdate(JSON.stringify({ answer: 'Yes', replaceStepsFrom: 0, currentStep: 0 }));
    expect(u.replaceStepsFrom).toBeUndefined();
    expect(u.currentStep).toBeUndefined();
    expect(u.answer).toBe('Yes');
  });
  it('gives a spoken fallback when answer is missing', () => {
    expect(parseSceneUpdate('{}').answer).toMatch(/couldn't tell/);
  });
});

describe('firstLook / lookAgain', () => {
  it('sends the image first, then the text', async () => {
    const m = model(JSON.stringify({ device: 'laptop', parts: [], fasteners: [], steps: [], hazards: [], unsure: [] }));
    await firstLook(m, frame, 'swap the SSD');
    const req = (m.generateContent.mock.calls[0] as unknown as [unknown[]])[0];
    expect(req[0]).toEqual({ inlineData: { mimeType: 'image/jpeg', data: 'abc' } });
    expect(req[1]).toHaveProperty('text');
  });
  it('retries a 429, then succeeds', async () => {
    const m = model(new Error('429 Too Many Requests'), '{"answer":"It is the battery plug."}');
    const sleep = vi.fn(async () => {});
    const u = await (lookAgain as any)(m, frame, { scene: S, currentStep: 1, lookFor: 'x', question: 'y' }, { sleep });
    expect(u.answer).toBe('It is the battery plug.');
    expect(sleep).toHaveBeenCalledWith(3000);
  });
  it('does not retry a non-retryable error', async () => {
    const m = model(new Error('400 bad request'));
    await expect((firstLook as any)(m, frame, 'g', { sleep: async () => {} })).rejects.toThrow('400');
    expect(m.generateContent).toHaveBeenCalledOnce();
  });
});

describe('mergeUpdate', () => {
  it('bumps version, adds parts and appends steps', () => {
    const m = mergeUpdate(S, emptyUpdate({
      addParts: [{ id: 'p99', name: 'Spare screw tray', where: 'left', purpose: 'holds screws' }],
      steps: [{ n: 1, instruction: 'Extra step', partIds: ['p99'], fastenerIds: [], doneWhen: 'done' }],
    }));
    expect(m.version).toBe(S.version + 1);
    expect(m.parts).toHaveLength(S.parts.length + 1);
    expect(m.steps).toHaveLength(S.steps.length + 1);
    expect(m.steps.at(-1)!.n).toBe(S.steps.length + 1);
    expect(S.parts).toHaveLength((scene as any).parts.length); // input not mutated
  });
  it('replaces steps from a given number', () => {
    const m = mergeUpdate(S, emptyUpdate({
      replaceStepsFrom: 3,
      steps: [{ n: 3, instruction: 'New three', partIds: [], fastenerIds: [], doneWhen: 'd' }],
    }));
    expect(m.steps).toHaveLength(3);
    expect(m.steps[2].instruction).toBe('New three');
    expect(m.steps[1].instruction).toBe(S.steps[1].instruction);
  });
  it('renames a colliding new part id and updates its references', () => {
    const m = mergeUpdate(S, emptyUpdate({
      addParts: [{ id: 'p1', name: 'Clash', where: 'w', purpose: 'p' }],
      addFasteners: [{ id: 'f1', type: 'clip', where: 'w', count: 1, partId: 'p1' }],
    }));
    const clash = m.parts.find((p) => p.name === 'Clash')!;
    expect(clash.id).not.toBe('p1');
    expect(new Set(m.parts.map((p) => p.id)).size).toBe(m.parts.length);
    expect(m.fasteners.at(-1)!.partId).toBe(clash.id);
  });
  it('updates a part by id without dropping fields', () => {
    const m = mergeUpdate(S, emptyUpdate({ updateParts: [{ id: 'p3', name: '', where: 'right edge', purpose: '' }] }));
    const p3 = m.parts.find((p) => p.id === 'p3')!;
    expect(p3.where).toBe('right edge');
    expect(p3.name).toBe(S.parts.find((p) => p.id === 'p3')!.name);
  });
});

describe('look-again prompt', () => {
  it('includes what to look for and stays compact', () => {
    const p = lookAgainPrompt({ scene: S, currentStep: 2, lookFor: 'which connector is touched', question: 'is this it' });
    expect(p).toContain('which connector is touched');
    expect(summarizeScene(S, 2).length).toBeLessThan(6000);
  });
});

describe('kinds and focus', () => {
  it('parses step kinds, defaults unknown ones to action, and makes step 1 (safety) an action', () => {
    const m = parseSceneMap(JSON.stringify({ steps: [
      { n: 1, instruction: 'Shut it down and unplug it', kind: 'inspection' },
      { n: 2, instruction: 'Find the SSD', kind: 'location' },
      { n: 3, instruction: 'Check it is flat', kind: 'inspection' },
      { n: 4, instruction: 'Undo the screw', kind: 'banana' },
      { n: 5, instruction: 'Lift it out' },
    ] }), 'g');
    expect(m.steps.map((s) => s.kind)).toEqual(['action', 'location', 'inspection', 'action', 'action']);
  });
  it('keeps valid highlights, up to four', () => {
    const many = Array.from({ length: 6 }, (_, i) => ({ label: `P${i}`, box: [100, 200, 300, 400] }));
    const u = parseSceneUpdate(JSON.stringify({ answer: 'Yes', highlights: [{ label: 'Battery connector', box: [100, 200, 300, 400] }, ...many] }));
    expect(u.highlights?.[0]).toEqual({ label: 'Battery connector', box: [100, 200, 300, 400] });
    expect(u.highlights).toHaveLength(4);
  });
  it('drops broken highlight boxes', () => {
    for (const box of [[1, 2, 3], [300, 200, 100, 400], [0, 0, 2000, 10], 'x']) {
      expect(parseSceneUpdate(JSON.stringify({ answer: 'Yes', highlights: [{ label: 'P', box }] })).highlights).toBeUndefined();
    }
    expect(parseSceneUpdate(JSON.stringify({ answer: 'Yes', highlights: [{ box: [1, 2, 3, 4] }] })).highlights).toBeUndefined();
  });
});

describe('find parts', () => {
  it('keeps valid boxes, drops bad ones, caps the count', async () => {
    const { parseFoundParts, findParts, MAX_PARTS } = await import('../src/scene/look');
    const many = Array.from({ length: 20 }, (_, i) => ({ label: `Part ${i}`, box_2d: [10, 10, 100, 100] }));
    expect(parseFoundParts(JSON.stringify({ items: many }))).toHaveLength(MAX_PARTS);
    const parts = parseFoundParts(JSON.stringify({ items: [
      { label: 'Kettle', box_2d: [100, 200, 900, 800] },
      { label: 'Backwards', box_2d: [500, 500, 100, 100] },
      { label: 'Too big', box_2d: [0, 0, 1200, 500] },
      { label: '', box_2d: [1, 1, 2, 2] },
      { label: 'Lid', box_2d: ['120', 300, 250, 700] },
    ] }));
    expect(parts).toEqual([
      { label: 'Kettle', box: [100, 200, 900, 800] },
      { label: 'Lid', box: [120, 300, 250, 700] },
    ]);
    const model = { generateContent: async () => ({ response: { text: () => '{"items":[{"label":"Switch","box_2d":[1,2,3,4]}]}' } }) };
    expect(await findParts(model as never, { base64: 'x', mimeType: 'image/jpeg', w: 1, h: 1, at: 0 } as never)).toEqual([{ label: 'Switch', box: [1, 2, 3, 4] }]);
  });
});

describe('step kinds and summary', () => {
  it('keeps testing steps and the spoken summary', async () => {
    const { parseSceneMap } = await import('../src/scene/look');
    const map = parseSceneMap(JSON.stringify({
      device: 'laptop', summary: 'A laptop. Ten steps.', parts: [], fasteners: [], hazards: [], unsure: [],
      steps: [
        { n: 1, instruction: 'Check the screws', partIds: [], fastenerIds: [], doneWhen: 'x', kind: 'inspection' },
        { n: 2, instruction: 'Undo the screws', partIds: [], fastenerIds: [], doneWhen: 'x', kind: 'action' },
        { n: 3, instruction: 'Press each key', partIds: [], fastenerIds: [], doneWhen: 'x', kind: 'testing' },
        { n: 4, instruction: 'Odd', partIds: [], fastenerIds: [], doneWhen: 'x', kind: 'dance' },
      ],
    }), 'fix it');
    expect(map.summary).toBe('A laptop. Ten steps.');
    expect(map.steps.map((s) => s.kind)).toEqual(['action', 'action', 'testing', 'action']);
  });
});

describe('regressions (fix/ui-talk-bugs)', () => {
  it('renamed ids keep their step and fastener links', () => {
    const m = parseSceneMap(JSON.stringify({
      parts: [{ id: 'ssd', name: 'SSD' }],
      fasteners: [{ id: 'screw', type: 'Phillips screw', count: 1, partId: 'ssd' }],
      steps: [{ n: 1, instruction: 'Unplug it' }, { n: 2, instruction: 'Undo the SSD screw', partIds: ['ssd'], fastenerIds: ['screw'] }],
    }), 'g');
    expect(m.parts[0].id).toBe('p1');
    expect(m.fasteners[0].id).toBe('f1');
    expect(m.fasteners[0].partId).toBe('p1');
    expect(m.steps[1].partIds).toEqual(['p1']);
    expect(m.steps[1].fastenerIds).toEqual(['f1']);
  });

  it('replaceStepsFrom with no steps keeps the plan', () => {
    const m = mergeUpdate(S, emptyUpdate({ replaceStepsFrom: 3, steps: [] }));
    expect(m.steps.length).toBe(S.steps.length);
  });
});
