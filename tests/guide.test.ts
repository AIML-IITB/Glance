import { describe, expect, it, vi } from 'vitest';
import scene from './fixtures/scene.json';
import { buildGuidePrompt } from '../src/guide/prompt';
import { guide, parseGuideReply } from '../src/guide/guide';
import { shouldLook } from '../src/guide/shouldLook';
import { createSession, type SessionDeps } from '../src/guide/session';
import { GUIDE_SCHEMA } from '../src/guide/schema';
import { pickEnglishVoice } from '../src/voice/speaker';
import { createListener } from '../src/voice/listener';
import type { Chunk, GuideReply, Hit, SceneMap, SceneUpdate } from '../src/types';

const S = scene as unknown as SceneMap;
const chunk = (id: string, text: string): Chunk => ({ id, kind: 'step', ref: id, text });
const hit = (score: number, text = 'some fact'): Hit => ({ chunk: chunk('step:1', text), score });
const fakeModel = (text: string, src?: string) => ({
  generateContent: vi.fn(async () => ({ response: { text: () => text, inferenceSource: src } })),
});

describe('prompt', () => {
  const input = {
    question: 'how many screws on the bottom panel',
    hits: S.steps.slice(0, 4).map((s) => hit(0.8, s.instruction.repeat(8))),
    currentStep: S.steps[1],
    totalSteps: S.steps.length,
    device: S.device,
    goal: S.goal,
    recent: [1, 2, 3, 4].map((i) => ({ heard: 'q' + i, said: 'a' + i })),
  };
  it('is compact and includes the essentials', () => {
    const p = buildGuidePrompt(input);
    expect(p.length / 4).toBeLessThan(1500); // approx tokens, far below 3000
    expect(p).toContain('Step 2 of 9');
    expect(p).toContain(S.device);
    expect(p).toContain(S.goal);
    expect(p).toContain('how many screws');
    expect(p).toContain('need_look');
    expect(p).toContain('battery');
    expect(p).not.toContain('q1'); // only last 3 exchanges
    expect(p).toContain('q4');
  });
  it('always includes the current step even with no hits', () => {
    const p = buildGuidePrompt({ ...input, hits: [] });
    expect(p).toContain(S.steps[1].instruction);
  });
  it('schema has the three actions', () => {
    expect(GUIDE_SCHEMA.properties.action.enum).toEqual(['answer', 'need_look', 'step_done']);
  });
});

describe('parsing', () => {
  it('parses clean, fenced and wrapped JSON', () => {
    expect(parseGuideReply('{"action":"answer","say":"Use a Phillips zero."}', 'q').say).toBe('Use a Phillips zero.');
    expect(parseGuideReply('```json\n{"action":"step_done","say":"Good. Next."}\n```', 'q').action).toBe('step_done');
    expect(parseGuideReply('Sure! {"action":"answer","say":"Ok"} bye', 'q').action).toBe('answer');
  });
  it('reads a valid kind and ignores others', () => {
    expect(parseGuideReply('{"action":"answer","say":"Left edge.","kind":"location"}', 'q').kind).toBe('location');
    expect(parseGuideReply('{"action":"answer","say":"Ok.","kind":"dance"}', 'q').kind).toBeUndefined();
  });

  it('fills look_for for need_look and strips markdown', () => {
    const r = parseGuideReply('{"action":"need_look","say":"**Let me** look"}', 'which cable');
    expect(r.look_for).toBe('which cable');
    expect(r.say).toBe('Let me look');
  });
  it('falls back on junk', () => {
    for (const junk of ['', 'not json', '{"action":"dance","say":"x"}', '{"action":"answer"}', '{bad']) {
      expect(parseGuideReply(junk, 'q')).toEqual({ action: 'need_look', say: 'Let me take a look.', look_for: 'q' });
    }
  });
  it('guide maps inferenceSource and survives a throwing text()', async () => {
    const input = { question: 'q', hits: [], currentStep: null, totalSteps: 0, device: 'd', goal: 'g', recent: [] };
    expect((await guide(fakeModel('{"action":"answer","say":"hi"}', 'in_cloud'), input)).source).toBe('in_cloud');
    expect((await guide(fakeModel('{"action":"answer","say":"hi"}', 'on_device'), input)).source).toBe('on_device');
    const bad = { generateContent: async () => ({ response: { text: () => { throw new Error('blocked'); } } }) };
    expect((await guide(bad as any, input)).reply.action).toBe('need_look');
  });
});

describe('shouldLook', () => {
  const r = (action: GuideReply['action']): GuideReply => ({ action, say: 'x' });
  const base = { hits: [hit(0.9)], lowScoreThreshold: 0.35 };
  it('model_asked', () => {
    expect(shouldLook({ ...base, reply: r('need_look'), question: 'what screwdriver' })).toEqual({ look: true, reason: 'model_asked' });
  });
  it('user_asked', () => {
    for (const q of ['can you see this', 'look at this cable', 'check this please', 'is this the right one', 'is this the connector']) {
      expect(shouldLook({ ...base, reply: r('answer'), question: q })).toEqual({ look: true, reason: 'user_asked' });
    }
  });
  it('step_done', () => {
    expect(shouldLook({ ...base, reply: r('step_done'), question: 'all done' })).toEqual({ look: true, reason: 'step_done' });
  });
  it('low_score', () => {
    expect(shouldLook({ ...base, hits: [hit(0.1)], reply: r('answer'), question: 'what is the weather' })).toEqual({ look: true, reason: 'low_score' });
    expect(shouldLook({ ...base, hits: [], reply: r('answer'), question: 'hmm' }).reason).toBe('low_score');
  });
  it('no look for a confident answer', () => {
    expect(shouldLook({ ...base, reply: r('answer'), question: 'what screwdriver do I need' })).toEqual({ look: false });
  });
});

describe('voice helpers', () => {
  it('picks an English voice', () => {
    expect(pickEnglishVoice([{ lang: 'fr-FR' }, { lang: 'en-GB' }, { lang: 'en-US' }])?.lang).toBe('en-US');
    expect(pickEnglishVoice([{ lang: 'fr-FR' }])).toBeNull();
  });
  it('listener reports unsupported without the API', () => {
    const l = createListener();
    expect(l.supported).toBe(false);
    expect(l.onDevice).toBe(false);
    const onError = vi.fn();
    l.start({ onFinal: () => {}, onError });
    expect(onError).toHaveBeenCalled();
  });
});

// ---------- session ----------
function setup(opts: { replies?: GuideReply[]; maxLooks?: number; lookFails?: boolean; score?: number } = {}) {
  const said: string[] = [];
  const replies = [...(opts.replies ?? [{ action: 'answer', say: 'A Phillips zero.' }])];
  const update: SceneUpdate = { answer: 'That is the battery plug.', addParts: [], updateParts: [], addFasteners: [], steps: [], unsure: [] };
  let active = 0;
  let maxActive = 0;
  const deps: SessionDeps = {
    camera: { start: async () => {}, stop: () => {}, active: true, capture: vi.fn(async () => ({ base64: 'x', mimeType: 'image/jpeg' as const, width: 1, height: 1 })) },
    firstLook: vi.fn(async () => structuredClone(S)),
    lookAgain: vi.fn(async () => {
      if (opts.lookFails) throw new Error('503');
      return update;
    }),
    mergeUpdate: vi.fn((sc: SceneMap) => ({ ...sc, version: sc.version + 1 })),
    chunkScene: vi.fn((sc: SceneMap) => sc.steps.map((s) => chunk('step:' + s.n, s.instruction))),
    retriever: { mode: 'bm25', index: vi.fn(async () => {}), search: vi.fn(async () => [hit(opts.score ?? 0.9)]) },
    guide: vi.fn(async () => {
      active++;
      maxActive = Math.max(maxActive, active);
      await new Promise((r) => setTimeout(r, 5));
      active--;
      return { reply: replies.shift() ?? { action: 'answer' as const, say: 'ok' }, source: 'on_device' as const };
    }),
    shouldLook,
    sceneModel: fakeModel(''),
    guideModel: fakeModel(''),
    speaker: { speaking: false, cancel() {}, say: async (t: string) => { said.push(t); } },
    settings: { lowScoreThreshold: 0.35, maxLooks: opts.maxLooks ?? 12 },
    onUpdate: vi.fn(),
  };
  return { deps, said, session: createSession(deps), maxActive: () => maxActive };
}

describe('session', () => {
  it('start: look, index, intro', async () => {
    const { deps, said, session } = setup();
    await session.start(S.goal);
    expect(deps.firstLook).toHaveBeenCalledOnce();
    expect(deps.retriever.index).toHaveBeenCalledOnce();
    expect(session.state.looks).toBe(1);
    expect(session.state.scene).not.toBeNull();
    expect(said[0]).toContain('14-inch');
    expect(said[0]).toContain('Step one');
    expect(session.state.turns[0].look?.reason).toBe('start');
    expect(deps.onUpdate).toHaveBeenCalled();
  });

  it('start can leave the intro for the UI to say', async () => {
    const { said, session } = setup();
    await session.start(S.goal, { speak: false });
    expect(said).toEqual([]);
    expect(session.state.turns[0].said).toContain('Step one');
  });

  it('start failure says so and rethrows', async () => {
    const { deps, said, session } = setup();
    (deps.firstLook as any).mockRejectedValueOnce(new Error('boom'));
    await expect(session.start('x')).rejects.toThrow();
    expect(said[0]).toContain("couldn't");
  });

  it('ask: confident answer does not look', async () => {
    const { deps, said, session } = setup();
    await session.start(S.goal);
    const t = await session.ask('what screwdriver do I need');
    expect(said.at(-1)).toBe('A Phillips zero.');
    expect(deps.lookAgain).not.toHaveBeenCalled();
    expect(t?.source).toBe('on_device');
    expect(t?.look).toBeUndefined();
  });

  it('ask: need_look looks, merges, re-indexes, speaks the answer', async () => {
    const { deps, said, session } = setup({ replies: [{ action: 'need_look', say: 'Let me take a look.', look_for: 'connector' }] });
    await session.start(S.goal);
    const t = await session.ask('is this the right connector');
    expect(deps.lookAgain).toHaveBeenCalledOnce();
    expect((deps.lookAgain as any).mock.calls[0][2].lookFor).toBe('connector');
    expect(deps.mergeUpdate).toHaveBeenCalled();
    expect(deps.retriever.index).toHaveBeenCalledTimes(2);
    expect(session.state.scene?.version).toBe(2);
    expect(said.slice(-2)).toEqual(['Let me take a look.', 'That is the battery plug.']);
    expect(t?.look).toMatchObject({ reason: 'model_asked', ok: true });
    expect(session.state.looks).toBe(2);
  });

  it('step_done advances and looks', async () => {
    const { deps, session } = setup({ replies: [{ action: 'step_done', say: 'Great. Next, remove the panel.' }] });
    await session.start(S.goal);
    const t = await session.ask('I am done with this step');
    expect(session.state.currentStep).toBe(2);
    expect(t?.look?.reason).toBe('step_done');
    expect(deps.lookAgain).toHaveBeenCalledOnce();
  });

  it('low score triggers a look', async () => {
    const { session } = setup({ score: 0.05 });
    await session.start(S.goal);
    const t = await session.ask('something odd');
    expect(t?.look?.reason).toBe('low_score');
  });

  it('respects maxLooks', async () => {
    const { deps, said, session } = setup({ maxLooks: 1, replies: [{ action: 'need_look', say: 'Let me take a look.' }] });
    await session.start(S.goal);
    const t = await session.ask('is this right');
    expect(deps.lookAgain).not.toHaveBeenCalled();
    expect(said.at(-1)).toContain("can't look again");
    expect(t?.look?.ok).toBe(false);
  });

  it('look failure is spoken and the loop continues', async () => {
    const { said, session } = setup({ lookFails: true, replies: [{ action: 'need_look', say: 'Let me take a look.' }, { action: 'answer', say: 'Fine.' }] });
    await session.start(S.goal);
    const t = await session.ask('is this right');
    expect(t?.look?.ok).toBe(false);
    expect(said.at(-1)).toContain("couldn't take a look");
    await session.ask('what next');
    expect(said.at(-1)).toBe('Fine.');
  });

  it('serialises concurrent asks', async () => {
    const { session, maxActive } = setup();
    await session.start(S.goal);
    await Promise.all([session.ask('one'), session.ask('two'), session.ask('three')]);
    expect(maxActive()).toBe(1);
    expect(session.state.turns.length).toBe(4);
  });

  it('a model that throws does not break the turn', async () => {
    const { deps, said, session } = setup();
    deps.guide = guide;
    deps.guideModel = { generateContent: vi.fn(async () => { throw new Error('Nano crashed'); }) };
    const s = createSession(deps);
    await s.start(S.goal);
    const t = await s.ask('what screwdriver do I need');
    expect(t).not.toBeNull();
    expect(s.state.turns.length).toBe(2);
    expect(t?.source).toBe('rules');
    expect(t?.look?.reason).toBe('model_asked');
    expect(said.at(-1)).toBe('That is the battery plug.');
  });

  it('records the step and kind on each turn', async () => {
    const { session } = setup({ replies: [{ action: 'answer', say: 'Left edge.', kind: 'location' }] });
    await session.start(S.goal);
    const t = await session.ask('where is the plug');
    expect(t?.step).toBe(1);
    expect(t?.kind).toBe('location');
  });

  it('goTo jumps, clamps and reads the step out', async () => {
    const { said, session } = setup();
    await session.start(S.goal);
    await session.goTo(3);
    expect(session.state.currentStep).toBe(3);
    expect(said.at(-1)).toContain('Step 3');
    await session.goTo(999);
    expect(session.state.currentStep).toBe(S.steps.length);
    await session.goTo(-5);
    expect(session.state.currentStep).toBe(1);
  });

  it('cloud mode sends guide questions to the cloud model', async () => {
    const { deps } = setup();
    const cloud = fakeModel('');
    deps.cloudGuideModel = cloud;
    const s = createSession(deps);
    await s.start(S.goal);
    await s.ask('one');
    expect((deps.guide as any).mock.calls.at(-1)[0]).toBe(deps.guideModel);
    s.setCloudMode(true);
    expect(s.cloudMode).toBe(true);
    await s.ask('two');
    expect((deps.guide as any).mock.calls.at(-1)[0]).toBe(cloud);
    s.setCloudMode(false);
    await s.ask('three');
    expect((deps.guide as any).mock.calls.at(-1)[0]).toBe(deps.guideModel);
  });

  it('keeps the focus box from a look', async () => {
    const { deps, session } = setup({ replies: [{ action: 'need_look', say: 'Let me take a look.' }] });
    (deps.lookAgain as any).mockResolvedValueOnce({ answer: 'That one.', addParts: [], updateParts: [], addFasteners: [], steps: [], unsure: [], focus: { label: 'Plug', box: [1, 2, 3, 4] } });
    await session.start(S.goal);
    const t = await session.ask('is this it');
    expect(t?.focus).toEqual({ label: 'Plug', box: [1, 2, 3, 4] });
  });

  it('lookNow, nextStep, prevStep', async () => {
    const { deps, said, session } = setup();
    await session.start(S.goal);
    const t = await session.lookNow();
    expect(t?.look?.reason).toBe('manual');
    expect(deps.lookAgain).toHaveBeenCalledOnce();
    await session.nextStep();
    expect(session.state.currentStep).toBe(2);
    expect(said.at(-1)).toContain('Step 2');
    await session.prevStep();
    await session.prevStep();
    expect(session.state.currentStep).toBe(1);
  });
});
