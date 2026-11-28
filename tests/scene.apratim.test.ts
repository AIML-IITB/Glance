import { describe, expect, it, vi } from 'vitest';
import fixture from './fixtures/scene.json';
import { firstLook, lookAgain, parseJsonObject, parseSceneMap, parseSceneUpdate } from '../src/scene/look';
import { mergeUpdate } from '../src/scene/merge';
import { lookAgainPrompt, summarizeScene } from '../src/scene/prompt';
import type { ModelLike, ModelPart } from '../src/contracts';
import type { Frame, SceneMap, SceneUpdate } from '../src/types';

const S = fixture as unknown as SceneMap;
const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v));
const frame: Frame = { base64: 'QUJD', mimeType: 'image/jpeg', width: 4, height: 3 };

const sceneJson = {
  goal: 'swap the ssd',
  device: 'laptop',
  parts: [
    { id: 'p1', name: 'SSD', where: 'upper left', purpose: 'storage' },
    { id: 'p2', name: 'Battery', where: 'bottom', purpose: 'power' },
  ],
  fasteners: [{ id: 'f1', type: 'Phillips #0 screw', size: 'M2 x 3mm', where: 'end of SSD', count: 1, partId: 'p1' }],
  steps: [
    { n: 1, instruction: 'Unplug everything.', partIds: [], fastenerIds: [], doneWhen: 'Unplugged.' },
    { n: 2, instruction: 'Remove the SSD screw.', partIds: ['p1'], fastenerIds: ['f1'], doneWhen: 'Screw out.' },
  ],
  hazards: ['Disconnect the battery.'],
  unsure: [],
};

/** Fake model: returns replies in order; an Error entry is thrown instead. */
function fakeModel(replies: (string | Error)[]) {
  const calls: (string | ModelPart[])[] = [];
  const model: ModelLike = {
    generateContent: vi.fn(async (req: string | ModelPart[]) => {
      calls.push(req);
      const r = replies[Math.min(calls.length - 1, replies.length - 1)];
      if (r instanceof Error) throw r;
      return { response: { text: () => r } };
    }),
  };
  return { model, calls };
}
const http = (status: number, msg = `HTTP ${status}`) => Object.assign(new Error(msg), { status });

describe('parseJsonObject', () => {
  it('strips ```json fences and surrounding chatter', () => {
    expect(parseJsonObject('Sure! Here it is:\n```json\n{"a":1}\n```\nHope that helps')).toEqual({ a: 1 });
    expect(parseJsonObject('```\n{"a":2}\n```')).toEqual({ a: 2 });
  });
  it('pulls the outermost object out of junk', () => {
    expect(parseJsonObject('blah {"a":{"b":3}} trailing')).toEqual({ a: { b: 3 } });
  });
  it('throws on non-JSON, arrays and empty input', () => {
    expect(() => parseJsonObject('no json here')).toThrow();
    expect(() => parseJsonObject('[1,2]')).toThrow();
    expect(() => parseJsonObject('')).toThrow();
    expect(() => parseJsonObject('{"a": ')).toThrow();
  });
});

describe('parseSceneMap', () => {
  it('parses a clean reply and adds id, version, createdAt', () => {
    const s = parseSceneMap(JSON.stringify(sceneJson), 'swap the ssd');
    expect(s.id).toMatch(/^scene-/);
    expect(s.version).toBe(1);
    expect(typeof s.createdAt).toBe('number');
    expect(s.parts.map((p) => p.id)).toEqual(['p1', 'p2']);
    expect(s.fasteners[0]).toMatchObject({ id: 'f1', size: 'M2 x 3mm', partId: 'p1', count: 1 });
    expect(s.steps[1]).toMatchObject({ n: 2, partIds: ['p1'], fastenerIds: ['f1'] });
    expect(s.hazards).toEqual(['Disconnect the battery.']);
  });

  it('accepts fenced output', () => {
    const s = parseSceneMap('```json\n' + JSON.stringify(sceneJson) + '\n```', 'g');
    expect(s.parts).toHaveLength(2);
  });

  it('fills defaults when fields are missing', () => {
    const s = parseSceneMap('{}', 'fix it');
    expect(s).toMatchObject({ goal: 'fix it', device: 'Unknown device', parts: [], fasteners: [], steps: [], hazards: [], unsure: [] });
    // goal falls back to the model's when the user's is blank
    expect(parseSceneMap('{"goal":"model goal"}', '  ').goal).toBe('model goal');
  });

  it('drops junk items and wrong types without crashing', () => {
    const s = parseSceneMap(
      JSON.stringify({
        device: 42,
        parts: [null, 'x', { name: '' }, { id: 'p1', name: 'Fan' }, 7],
        fasteners: [{ type: 'clip', count: 'three' }, { type: '' }, { type: 'screw', count: -2, size: '' }],
        steps: [{ instruction: 'Do B', n: 2 }, { instruction: '' }, { instruction: 'Do A', n: 1, partIds: 'p1' }],
        hazards: 'not an array',
        unsure: ['', 'label', 5],
      }),
      'g',
    );
    expect(s.device).toBe('42');
    expect(s.parts).toEqual([{ id: 'p1', name: 'Fan', where: '', purpose: '' }]);
    expect(s.fasteners.map((f) => f.count)).toEqual([1, 1]);
    expect(s.fasteners[1].size).toBeUndefined();
    // sorted by the model's numbering, then renumbered 1..n, defaults filled
    expect(s.steps.map((x) => [x.n, x.instruction])).toEqual([[1, 'Do A'], [2, 'Do B']]);
    expect(s.steps[0].partIds).toEqual([]);
    expect(s.steps[0].doneWhen).toBeTruthy();
    expect(s.hazards).toEqual([]);
    expect(s.unsure).toEqual(['label', '5']);
  });

  it('makes ids unique, renames malformed ids and keeps step refs valid', () => {
    const s = parseSceneMap(
      JSON.stringify({
        parts: [
          { id: 'p1', name: 'A' },
          { id: 'p1', name: 'B' },
          { id: 'battery', name: 'Battery' },
          { name: 'No id' },
        ],
        fasteners: [{ id: 'screw-1', type: 'screw', partId: 'battery' }, { id: 'f1', type: 'clip', partId: 'p99' }],
        steps: [{ n: 1, instruction: 'Unplug the battery', partIds: ['battery', 'ghost'], fastenerIds: ['screw-1', 'f9'] }],
      }),
      'g',
    );
    const ids = s.parts.map((p) => p.id);
    expect(new Set(ids).size).toBe(4);
    for (const id of ids) expect(id).toMatch(/^p\d+$/);
    const battery = s.parts.find((p) => p.name === 'Battery')!;
    const screw = s.fasteners.find((f) => f.type === 'screw')!;
    expect(screw.id).toMatch(/^f\d+$/);
    expect(screw.partId).toBe(battery.id);
    expect(s.fasteners.find((f) => f.type === 'clip')!.partId).toBeUndefined(); // unknown part dropped
    expect(s.steps[0].partIds).toEqual([battery.id]);
    expect(s.steps[0].fastenerIds).toEqual([screw.id]);
  });

  it('throws on junk (callers turn this into a spoken error)', () => {
    expect(() => parseSceneMap('I cannot help with that.', 'g')).toThrow(/JSON/);
  });
});

describe('parseSceneUpdate', () => {
  it('parses a full update', () => {
    const u = parseSceneUpdate(
      '```json\n' +
        JSON.stringify({
          answer: 'It is the white plug.',
          addParts: [{ id: 'p9', name: 'Plug', where: 'left', purpose: 'power' }],
          updateParts: [{ id: 'p2', name: 'Battery pack', where: '', purpose: '' }],
          addFasteners: [{ id: 'f6', type: 'Torx T5', where: 'corner', count: 2 }],
          replaceStepsFrom: 3,
          steps: [{ n: 3, instruction: 'Pull the plug.', partIds: ['p9'], fastenerIds: [], doneWhen: 'Out.' }],
          currentStep: 2,
          unsure: ['colour'],
        }) +
        '\n```',
    );
    expect(u.answer).toBe('It is the white plug.');
    expect(u.addParts[0].id).toBe('p9');
    expect(u.updateParts).toEqual([{ id: 'p2', name: 'Battery pack', where: '', purpose: '' }]);
    expect(u.addFasteners[0]).toMatchObject({ id: 'f6', count: 2 });
    expect(u.replaceStepsFrom).toBe(3);
    expect(u.steps[0]).toMatchObject({ n: 1, instruction: 'Pull the plug.', partIds: ['p9'] });
    expect(u.currentStep).toBe(2);
    expect(u.unsure).toEqual(['colour']);
  });

  it('fills defaults for missing fields and treats 0 as unset', () => {
    const u = parseSceneUpdate('{"replaceStepsFrom":0,"currentStep":0}');
    expect(u.answer).toMatch(/couldn't tell/i);
    expect(u).toMatchObject({ addParts: [], updateParts: [], addFasteners: [], steps: [], unsure: [] });
    expect(u.replaceStepsFrom).toBeUndefined();
    expect(u.currentStep).toBeUndefined();
  });

  it('ignores replaceStepsFrom when there are no replacement steps', () => {
    expect(parseSceneUpdate('{"answer":"ok","replaceStepsFrom":2,"steps":[]}').replaceStepsFrom).toBeUndefined();
  });

  it('drops updateParts without an id and junk entries', () => {
    const u = parseSceneUpdate('{"answer":"a","updateParts":[{"name":"x"},null,{"id":"p1","name":"y"}]}');
    expect(u.updateParts.map((p) => p.id)).toEqual(['p1']);
  });

  it('throws on junk', () => {
    expect(() => parseSceneUpdate('<html>502</html>')).toThrow();
  });
});

describe('firstLook / lookAgain', () => {
  it('sends the image part first, then the prompt text', async () => {
    const { model, calls } = fakeModel([JSON.stringify(sceneJson)]);
    const s = await firstLook(model, frame, 'swap the ssd');
    expect(s.parts).toHaveLength(2);
    const req = calls[0] as ModelPart[];
    expect(Array.isArray(req)).toBe(true);
    expect(req[0]).toEqual({ inlineData: { mimeType: 'image/jpeg', data: 'QUJD' } });
    expect((req[1] as { text: string }).text).toContain('swap the ssd');
  });

  it('retries on 429 with the injected sleep, then succeeds', async () => {
    const { model, calls } = fakeModel([http(429), new Error('[429] Too Many Requests'), JSON.stringify(sceneJson)]);
    const sleep = vi.fn(async (_ms: number) => {});
    const s = await firstLook(model, frame, 'g', { sleep, backoffMs: [1, 2, 3] });
    expect(s.steps).toHaveLength(2);
    expect(calls).toHaveLength(3);
    expect(sleep.mock.calls.map((c) => c[0])).toEqual([1, 2]);
  });

  it('uses 3/8/20 s by default and gives up after the backoff list', async () => {
    const { model, calls } = fakeModel([http(429)]);
    const sleep = vi.fn(async (_ms: number) => {});
    await expect(firstLook(model, frame, 'g', { sleep })).rejects.toThrow(/429/);
    expect(calls).toHaveLength(4); // 1 try + 3 retries
    expect(sleep.mock.calls.map((c) => c[0])).toEqual([3000, 8000, 20000]);
  });

  it('retries Firebase AIError-style errors (status in customErrorData)', async () => {
    const aiErr = Object.assign(new Error('[AI/fetch-error] Error fetching'), { customErrorData: { status: 503 } });
    const { model, calls } = fakeModel([aiErr, JSON.stringify(sceneJson)]);
    await firstLook(model, frame, 'g', { sleep: async () => {}, backoffMs: [1] });
    expect(calls).toHaveLength(2);
  });

  it('does not retry non-retryable errors', async () => {
    const { model, calls } = fakeModel([http(400, 'Bad request: invalid argument')]);
    const sleep = vi.fn(async (_ms: number) => {});
    await expect(firstLook(model, frame, 'g', { sleep })).rejects.toThrow(/Bad request/);
    expect(calls).toHaveLength(1);
    expect(sleep).not.toHaveBeenCalled();
  });

  it('lookAgain sends image first and a prompt with the scene summary, question and look_for', async () => {
    const { model, calls } = fakeModel([http(429), '{"answer":"The white plug on the left.","currentStep":4}']);
    const sleep = vi.fn(async (_ms: number) => {});
    const u = await lookAgain(
      model,
      frame,
      { scene: S, currentStep: 4, lookFor: 'battery connector', question: 'where is the battery plug' },
      { sleep, backoffMs: [5] },
    );
    expect(u.answer).toBe('The white plug on the left.');
    expect(u.currentStep).toBe(4);
    expect(sleep).toHaveBeenCalledWith(5);
    const req = calls[1] as ModelPart[];
    expect(req[0]).toHaveProperty('inlineData');
    const text = (req[1] as { text: string }).text;
    expect(text).toContain('battery connector');
    expect(text).toContain('where is the battery plug');
    expect(text).toContain('p3 Battery connector');
    expect(text).toContain('Current step: 4');
  });
});

describe('prompts', () => {
  it('scene summary stays compact', () => {
    expect(summarizeScene(S, 1).length).toBeLessThan(2500);
    expect(lookAgainPrompt({ scene: S, currentStep: 1, lookFor: 'x', question: 'y' })).toContain('disconnect the battery');
  });
});

describe('mergeUpdate', () => {
  const empty: SceneUpdate = { answer: 'ok', addParts: [], updateParts: [], addFasteners: [], steps: [], unsure: [] };
  const step = (instruction: string, partIds: string[] = [], fastenerIds: string[] = []) => ({
    n: 99, instruction, partIds, fastenerIds, doneWhen: 'done',
  });

  it('bumps the version and keeps everything else on an empty update', () => {
    const m = mergeUpdate(S, empty);
    expect(m.version).toBe(S.version + 1);
    expect(m.id).toBe(S.id);
    expect(m.parts).toEqual(S.parts);
    expect(m.steps).toEqual(S.steps);
    expect(m.hazards).toEqual(S.hazards);
  });

  it('keeps ids unique, remapping colliding new ids and their references', () => {
    const m = mergeUpdate(S, {
      ...empty,
      addParts: [{ id: 'p3', name: 'Ribbon cable', where: 'top', purpose: 'keyboard' }, { id: 'p20', name: 'Pad', where: 'x', purpose: 'y' }],
      addFasteners: [{ id: 'f1', type: 'latch', where: 'top', count: 1, partId: 'p3' }],
      steps: [step('Open the ribbon latch.', ['p3', 'p2'], ['f1'])],
    });
    const pIds = m.parts.map((p) => p.id);
    const fIds = m.fasteners.map((f) => f.id);
    expect(new Set(pIds).size).toBe(pIds.length);
    expect(new Set(fIds).size).toBe(fIds.length);
    const ribbon = m.parts.find((p) => p.name === 'Ribbon cable')!;
    expect(ribbon.id).not.toBe('p3');
    expect(m.parts.find((p) => p.id === 'p3')!.name).toBe('Battery connector');
    expect(pIds).toContain('p20');
    const latch = m.fasteners.find((f) => f.type === 'latch')!;
    expect(latch.id).not.toBe('f1');
    expect(latch.partId).toBe(ribbon.id);
    const last = m.steps[m.steps.length - 1];
    expect(last.partIds).toEqual([ribbon.id, 'p2']);
    expect(last.fastenerIds).toEqual([latch.id]);
  });

  it('appends steps and renumbers when replaceStepsFrom is unset', () => {
    const m = mergeUpdate(S, { ...empty, steps: [step('Power on and check the drive.')] });
    expect(m.steps).toHaveLength(S.steps.length + 1);
    expect(m.steps.map((s) => s.n)).toEqual(m.steps.map((_, i) => i + 1));
    expect(m.steps[S.steps.length].instruction).toBe('Power on and check the drive.');
  });

  it('replaces steps from N onward', () => {
    const m = mergeUpdate(S, { ...empty, replaceStepsFrom: 5, steps: [step('New five.'), step('New six.')] });
    expect(m.steps).toHaveLength(6);
    expect(m.steps.slice(0, 4).map((s) => s.instruction)).toEqual(S.steps.slice(0, 4).map((s) => s.instruction));
    expect(m.steps[4]).toMatchObject({ n: 5, instruction: 'New five.' });
    expect(m.steps[5]).toMatchObject({ n: 6, instruction: 'New six.' });
  });

  it('does not wipe the plan when replaceStepsFrom has no steps', () => {
    const m = mergeUpdate(S, { ...empty, replaceStepsFrom: 2, steps: [] });
    expect(m.steps).toHaveLength(S.steps.length);
  });

  it('drops step refs to ids that exist nowhere', () => {
    const m = mergeUpdate(S, { ...empty, steps: [step('x', ['p404', 'p1'], ['f404'])] });
    const last = m.steps[m.steps.length - 1];
    expect(last.partIds).toEqual(['p1']);
    expect(last.fastenerIds).toEqual([]);
  });

  it('updates parts by id, keeping old fields when the new ones are blank; ignores unknown ids', () => {
    const m = mergeUpdate(S, {
      ...empty,
      updateParts: [
        { id: 'p4', name: '', where: 'upper left, under a foam pad', purpose: '' },
        { id: 'p77', name: 'Ghost', where: 'x', purpose: 'y' },
      ],
    });
    expect(m.parts.find((p) => p.id === 'p4')).toEqual({ ...S.parts[3], where: 'upper left, under a foam pad' });
    expect(m.parts).toHaveLength(S.parts.length);
  });

  it('merges unsure without duplicates', () => {
    const m = mergeUpdate(S, { ...empty, unsure: [S.unsure[0], 'screw length'] });
    expect(m.unsure).toEqual([S.unsure[0], 'screw length']);
  });

  it('is pure: the input scene and update are not mutated, output shares no arrays', () => {
    const scene = clone(S);
    const before = clone(scene);
    const update: SceneUpdate = {
      ...empty,
      addParts: [{ id: 'p1', name: 'Dup', where: 'w', purpose: 'p' }],
      updateParts: [{ id: 'p2', name: 'Battery pack', where: '', purpose: '' }],
      addFasteners: [{ id: 'f1', type: 'clip', where: 'w', count: 1 }],
      replaceStepsFrom: 3,
      steps: [step('x', ['p1'])],
      unsure: ['u'],
    };
    const updateBefore = clone(update);
    const m = mergeUpdate(scene, update);
    expect(scene).toEqual(before);
    expect(update).toEqual(updateBefore);
    m.steps[0].partIds.push('zzz');
    m.parts[0].name = 'changed';
    m.hazards.push('h');
    expect(scene).toEqual(before);
  });
});
