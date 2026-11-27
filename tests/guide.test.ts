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
  it('fills look_for for need_look and strips markdown', () => {
    const r = parseGuideReply('{"action":"need_look","say":"**Let me** look"}', 'which cable');
    expect(r.look_for).toBe('which cable');
    expect(r.say).toBe('Let me look');
  });
  it('falls back on junk', () => {
    for (const junk of ['', 'not json', '{"action":"dance","say":"x"}', '{"action":"answer"}', '{bad']) {
      const r = parseGuideReply(junk, 'q');
      expect(r).toMatchObject({ action: 'need_look', look_for: 'q' });
      expect(r.say).toMatch(/camera/);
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
  it('no low-score look for questions about Glance or small talk', () => {
    for (const q of ['did you call the cloud', 'are you running on device', 'how do you work', 'thanks', 'is my photo stored']) {
      expect(shouldLook({ ...base, hits: [hit(0.05)], reply: r('answer'), question: q })).toEqual({ look: false });
    }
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

  it('ask: need_look never captures by itself; it coaches and waits', async () => {
    const { deps, said, session } = setup({ replies: [{ action: 'need_look', say: 'Hold the connector towards the camera.', look_for: 'connector' }] });
    await session.start(S.goal);
    const t = await session.ask('is this the right connector');
    expect(deps.camera.capture).toHaveBeenCalledTimes(1); // first look only
    expect(deps.lookAgain).not.toHaveBeenCalled();
    expect(t?.look).toBeUndefined();
    expect(said.at(-1)).toMatch(/Take photo/);
    expect(session.pendingLook).toMatchObject({ reason: 'model_asked', lookFor: 'connector' });
  });

  it('takeLook runs the pending look as its own cloud turn', async () => {
    const { deps, said, session } = setup({ replies: [{ action: 'need_look', say: 'Show me.', look_for: 'connector' }] });
    await session.start(S.goal);
    await session.ask('is this the right connector');
    const t = await session.takeLook();
    expect(deps.lookAgain).toHaveBeenCalledOnce();
    expect((deps.lookAgain as any).mock.calls[0][2].lookFor).toBe('connector');
    expect(deps.retriever.index).toHaveBeenCalledTimes(2);
    expect(session.state.scene?.version).toBe(2);
    expect(t).toMatchObject({ source: 'in_cloud', said: 'That is the battery plug.', look: { reason: 'model_asked', ok: true } });
    expect(said.at(-1)).toBe('That is the battery plug.');
    expect(session.state.looks).toBe(2);
    expect(session.pendingLook).toBeNull();
  });

  it('saying "ready" takes the pending photo; "no" or a new question drops it', async () => {
    const a = setup({ replies: [{ action: 'need_look', say: 'Show me.' }] });
    await a.session.start(S.goal);
    await a.session.ask('is this right');
    const t = await a.session.ask('ready');
    expect(a.deps.lookAgain).toHaveBeenCalledOnce();
    expect(t?.source).toBe('in_cloud');

    const b = setup({ replies: [{ action: 'need_look', say: 'Show me.' }] });
    await b.session.start(S.goal);
    await b.session.ask('is this right');
    await b.session.ask('no thanks');
    expect(b.session.pendingLook).toBeNull();
    expect(b.deps.lookAgain).not.toHaveBeenCalled();

    const c = setup({ replies: [{ action: 'need_look', say: 'Show me.' }, { action: 'answer', say: 'Fine.' }] });
    await c.session.start(S.goal);
    await c.session.ask('is this right');
    await c.session.ask('what screwdriver do I need');
    expect(c.session.pendingLook).toBeNull();
    expect(c.deps.lookAgain).not.toHaveBeenCalled();
  });

  it('step_done advances and offers a check', async () => {
    const { deps, session } = setup({ replies: [{ action: 'step_done', say: 'Great. Next, remove the panel.' }] });
    await session.start(S.goal);
    await session.ask('I am done with this step');
    expect(session.state.currentStep).toBe(2);
    expect(session.pendingLook?.reason).toBe('step_done');
    expect(deps.lookAgain).not.toHaveBeenCalled();
  });

  it('low score only suggests a photo quietly', async () => {
    const { said, session } = setup({ score: 0.05 });
    await session.start(S.goal);
    await session.ask('something odd');
    expect(session.pendingLook).toMatchObject({ reason: 'low_score', prompt: '' });
    expect(said.at(-1)).toBe('A Phillips zero.');
  });

  it('respects maxLooks', async () => {
    const { deps, said, session } = setup({ maxLooks: 1, replies: [{ action: 'need_look', say: 'Show me.' }] });
    await session.start(S.goal);
    await session.ask('is this right');
    const t = await session.takeLook();
    expect(deps.lookAgain).not.toHaveBeenCalled();
    expect(said.at(-1)).toContain("can't look again");
    expect(t?.look?.ok).toBe(false);
  });

  it('look failure is spoken and the loop continues', async () => {
    const { said, session } = setup({ lookFails: true, replies: [{ action: 'need_look', say: 'Show me.' }, { action: 'answer', say: 'Fine.' }] });
    await session.start(S.goal);
    await session.ask('is this right');
    const t = await session.takeLook();
    expect(t?.look?.ok).toBe(false);
    expect(t?.source).toBe('rules');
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
