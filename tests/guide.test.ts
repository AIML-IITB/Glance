import { describe, expect, it, vi } from 'vitest';
import { PHOTO_SKIPPED } from '../src/contracts';
import scene from './fixtures/scene.json';
import { buildGuidePrompt } from '../src/guide/prompt';
import { guide, parseGuideReply } from '../src/guide/guide';
import { shouldLook } from '../src/guide/shouldLook';
import { createSession, DONE_HINT, type SessionDeps } from '../src/guide/session';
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
    // shouldLook still flags it; the session takes done at the user's word and only offers a photo.
    expect(shouldLook({ ...base, reply: r('step_done'), question: 'all done' })).toEqual({ look: true, reason: 'step_done' });
  });
  it('weak retrieval alone does not look (Nano has the whole-job sheet)', () => {
    expect(shouldLook({ ...base, hits: [hit(0.1)], reply: r('answer'), question: 'what is the weather' })).toEqual({ look: false });
    expect(shouldLook({ ...base, hits: [], reply: r('answer'), question: 'hmm' })).toEqual({ look: false });
    expect(shouldLook({ ...base, hits: [hit(0.1)], reply: r('need_look'), question: 'hmm' }).reason).toBe('model_asked');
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

  it('step_done advances at the user\'s word, with no cloud call, and offers a photo to check', async () => {
    const { deps, session } = setup({ replies: [{ action: 'step_done', say: 'Great. Next, remove the panel.' }] });
    await session.start(S.goal);
    const t = await session.ask('I am done with this step');
    expect(session.state.currentStep).toBe(2);
    expect(t?.look).toBeUndefined();
    expect(deps.lookAgain).not.toHaveBeenCalled();
    expect(t?.photoHint).toBeTruthy();
  });

  it('step_done reads the next step from the plan, not Nano\'s (possibly repeated) line', async () => {
    // From a live run: Nano answered "done" with its previous reply, word for word, step after step.
    const stale = 'Great, you have located the battery. Now, open the red plastic cover.';
    const { said, session } = setup({ replies: [{ action: 'step_done', say: stale }, { action: 'step_done', say: stale }] });
    await session.start(S.goal);
    const t1 = await session.ask('no corrosion or loose clamp');
    expect(said.at(-1)).toContain(`Step 2. ${S.steps[1].instruction}`);
    expect(said.at(-1)).not.toContain('red plastic cover');
    expect(t1?.step).toBe(2); // shown with the step it reads out
    await session.ask('terminals are tight');
    expect(said.at(-1)).toContain(`Step 3. ${S.steps[2].instruction}`);
  });

  it('step_done keeps its own quiet check: Nano\'s photo hint is ignored, and the check is about the finished step', async () => {
    const { session } = setup({ replies: [{ action: 'step_done', say: 'Good.', photo_hint: 'the battery' }] });
    await session.start(S.goal);
    const t = await session.ask('that step is finished');
    expect(t?.photoHint).toBe(DONE_HINT);
    expect(t?.photoAsk?.question).toBe('Is step 1 done?');
  });

  it('a done check photo is sent as it is, without "whether the current step is done"', async () => {
    const { deps, session } = setup();
    await session.start(S.goal);
    await session.lookNow({ lookFor: 'whether step 1 is done (open the case)', question: 'Is step 1 done?', exact: true });
    const ctx = (deps.lookAgain as ReturnType<typeof vi.fn>).mock.calls.at(-1)![2];
    expect(ctx.lookFor).toBe('whether step 1 is done (open the case)');
    expect(ctx.question).toBe('Is step 1 done?');
  });

  it('an off-topic question with a low score makes no cloud call', async () => {
    const { deps, said, session } = setup({ score: 0.05, replies: [{ action: 'answer', say: 'I can only help with this job.' }] });
    await session.start(S.goal);
    const t = await session.ask("what's the weather today?");
    expect(t?.look).toBeUndefined();
    expect(deps.lookAgain).not.toHaveBeenCalled();
    expect(said.at(-1)).toBe('I can only help with this job.');
  });

  it('maxLooks caps new photos; re-sending the last photo does not use it up', async () => {
    const { deps, said, session } = setup({ maxLooks: 1, replies: [{ action: 'need_look', say: 'Let me check.' }] });
    await session.start(S.goal); // the first photo uses the only new-photo slot
    // The last photo answers: allowed even at the cap, still counted as a cloud look.
    const t1 = await session.ask('is this right');
    expect(t1?.look).toMatchObject({ ok: true, reusedPhoto: true });
    expect(session.state.looks).toBe(2);
    // A photo the user sends now is over the cap.
    const t2 = await session.lookNow();
    expect(said.at(-1)).toContain("can't look again");
    expect(t2?.look?.ok).toBe(false);
    expect(deps.camera.capture).toHaveBeenCalledTimes(1);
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

  it('keeps the highlights from a look', async () => {
    const { deps, session } = setup({ replies: [{ action: 'need_look', say: 'Let me take a look.' }] });
    const highlights = [{ label: 'Plug', box: [1, 2, 3, 4] }, { label: 'Port', box: [5, 6, 7, 8] }];
    (deps.lookAgain as any).mockResolvedValueOnce({ answer: 'That one.', addParts: [], updateParts: [], addFasteners: [], steps: [], unsure: [], highlights });
    await session.start(S.goal);
    const t = await session.ask('is this it');
    expect(t?.highlights).toEqual(highlights);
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

describe('photo requests', () => {
  it('offers a photo of what the cloud names, without waiting for it', async () => {
    const { deps, said, session } = setup({ replies: [{ action: 'need_look', say: 'Let me check.', look_for: 'the ports' }] });
    await session.start('replace the keyboard');
    const captures = (deps.camera.capture as ReturnType<typeof vi.fn>).mock.calls.length;
    // The earlier photo can't answer, so the cloud names what a new one should show.
    (deps.lookAgain as ReturnType<typeof vi.fn>).mockResolvedValueOnce({ answer: '', addParts: [], updateParts: [], addFasteners: [], steps: [], unsure: [], needNewPhoto: true, newPhotoOf: 'the ports on the back' });
    const t = await session.ask('is this the right cable?');
    expect(t?.photoHint).toBe('the ports on the back');
    expect(said.at(-1)).toContain('If you send a photo of the ports on the back, I can check.');
    expect((deps.camera.capture as ReturnType<typeof vi.fn>).mock.calls.length).toBe(captures); // never waits on the camera
    expect(said.join(' ')).not.toContain("couldn't take a look");
    // The user takes it up: the photo goes with that offer.
    await session.lookNow({ lookFor: t!.photoHint!, question: t!.heard });
    const ctx = (deps.lookAgain as ReturnType<typeof vi.fn>).mock.calls.at(-1)![2];
    expect(ctx.reused).toBeUndefined();
    expect(ctx.question).toBe('is this the right cable?');
    expect(ctx.lookFor).toContain('the ports on the back');
  });
});

describe('intro line', () => {
  it('uses the summary, a punctuated hazard, then step one', async () => {
    const { introLine } = await import('../src/guide/session');
    const scene = { summary: "This is a laptop seen from above. We'll swap the keyboard in nine steps", device: 'laptop', hazards: ['Risk of electric shock if the battery is connected'] } as never;
    const first = { n: 1, instruction: 'Shut the laptop down', partIds: [], fastenerIds: [], doneWhen: '' };
    expect(introLine(scene, first)).toBe("This is a laptop seen from above. We'll swap the keyboard in nine steps. Be careful: risk of electric shock if the battery is connected. Step one. Shut the laptop down.");
  });
  it('falls back to the device without a summary or hazards', async () => {
    const { introLine } = await import('../src/guide/session');
    expect(introLine({ device: 'kettle', hazards: [] } as never, null)).toBe('This looks like kettle. Tell me what you would like to do first.');
  });
});

describe('device answers from the cloud notes', () => {
  it('sends the whole-job sheet to the on-device guide', async () => {
    const { deps, session } = setup({ replies: [{ action: 'answer', say: 'A Phillips number zero.' }] });
    await session.start('g');
    await session.ask('what screwdriver do I need?');
    const input = (deps.guide as ReturnType<typeof vi.fn>).mock.calls.at(-1)![1];
    expect(input.sheet).toContain('Steps:');
  });
});

describe('reusing the last photo', () => {
  const empty = { addParts: [], updateParts: [], addFasteners: [], steps: [], unsure: [] };
  it('answers from the earlier photo without asking for a new one', async () => {
    const { deps, said, session } = setup({ replies: [{ action: 'need_look', say: 'Let me check.', look_for: 'the fan' }] });
    await session.start('g');
    const captures = (deps.camera.capture as ReturnType<typeof vi.fn>).mock.calls.length;
    (deps.lookAgain as ReturnType<typeof vi.fn>).mockResolvedValueOnce({ ...empty, answer: 'The fan is top left.' });
    const t = await session.ask('where is the fan?');
    expect((deps.camera.capture as ReturnType<typeof vi.fn>).mock.calls.length).toBe(captures);
    expect((deps.lookAgain as ReturnType<typeof vi.fn>).mock.calls.at(-1)![2].reused).toBeDefined();
    expect(t?.look).toMatchObject({ ok: true, reusedPhoto: true });
    expect(said.at(-1)).toBe('The fan is top left.');
  });
  it('a manual photo with no offer carries the user\'s last question', async () => {
    const { deps, session } = setup({ replies: [{ action: 'answer', say: 'It is a washing machine.' }] });
    await session.start('g');
    await session.ask('is this even a washing machine?');
    await session.lookNow();
    expect((deps.lookAgain as ReturnType<typeof vi.fn>).mock.calls.at(-1)![2].question).toBe('is this even a washing machine?');
  });
  it('a camera press always sends a new photo', async () => {
    const { deps, session } = setup();
    await session.start('g');
    const captures = (deps.camera.capture as ReturnType<typeof vi.fn>).mock.calls.length;
    await session.lookNow();
    expect((deps.camera.capture as ReturnType<typeof vi.fn>).mock.calls.length).toBe(captures + 1);
  });
});

describe('step changes from looks', () => {
  const empty = { addParts: [], updateParts: [], addFasteners: [], steps: [], unsure: [] };
  it('an earlier photo never moves the step; a new photo does, and the answer moves with it', async () => {
    const { deps, session } = setup({ replies: [{ action: 'need_look', say: 'Let me check.', look_for: 'x' }] });
    await session.start('g');
    (deps.lookAgain as ReturnType<typeof vi.fn>).mockResolvedValueOnce({ ...empty, answer: 'Old photo says step 3.', currentStep: 3 });
    const t1 = await session.ask('where am I?');
    expect(session.state.currentStep).toBe(1);
    expect(t1?.step).toBe(1);
    (deps.lookAgain as ReturnType<typeof vi.fn>).mockResolvedValueOnce({ ...empty, answer: 'You are on step 3.', currentStep: 3 });
    const t2 = await session.lookNow();
    expect((deps.lookAgain as ReturnType<typeof vi.fn>).mock.calls.at(-1)![2].reused).toBeUndefined();
    expect(session.state.currentStep).toBe(3);
    expect(t2?.step).toBe(3);
  });
});

describe('location questions', () => {
  const empty = { addParts: [], updateParts: [], addFasteners: [], steps: [], unsure: [] };
  it('detects where-questions and location replies', () => {
    const reply = { action: 'answer' as const, say: 'It is top left.' };
    expect(shouldLook({ reply, question: 'Where is the battery?', hits: [hit(0.9)], lowScoreThreshold: 0.3 })).toEqual({ look: true, reason: 'location' });
    expect(shouldLook({ reply: { ...reply, kind: 'location' }, question: 'the fan?', hits: [hit(0.9)], lowScoreThreshold: 0.3 })).toEqual({ look: true, reason: 'location' });
    expect(shouldLook({ reply, question: 'How long does it take?', hits: [hit(0.9)], lowScoreThreshold: 0.3 })).toEqual({ look: false });
  });
  it('answers with the highlighted photo instead of spoken directions', async () => {
    const { deps, said, session } = setup({ replies: [{ action: 'answer', say: 'Go to the left side, then down past the fan, then...', kind: 'location' }] });
    await session.start('g');
    (deps.lookAgain as ReturnType<typeof vi.fn>).mockResolvedValueOnce({ ...empty, answer: "It's the plug on the left, highlighted.", highlights: [{ label: 'Battery plug', box: [1, 2, 3, 4] }] });
    const t = await session.ask('where is the battery plug?');
    expect(said).not.toContain('Go to the left side, then down past the fan, then...');
    expect(said.at(-1)).toBe("It's the plug on the left, highlighted.");
    expect(t?.highlights).toHaveLength(1);
  });
  it('falls back to spoken directions when the look fails', async () => {
    const { said, session } = setup({ lookFails: true, replies: [{ action: 'answer', say: 'It is under the fan.' }] });
    await session.start('g');
    await session.ask('where is the battery plug?');
    expect(said.at(-1)).toBe('It is under the fan.');
  });
});

describe('regressions (fix/ui-talk-bugs)', () => {
  it('a look that shortens the plan keeps the current step inside it', async () => {
    const { deps, session } = setup({ replies: [{ action: 'need_look', say: 'Let me check.' }] });
    (deps.mergeUpdate as any).mockImplementation((sc: SceneMap) => ({ ...sc, steps: sc.steps.slice(0, 3), version: sc.version + 1 }));
    await session.start(S.goal);
    for (let i = 0; i < 6; i++) await session.nextStep();
    expect(session.state.currentStep).toBe(7);
    await session.ask('is this right?');
    expect(session.state.currentStep).toBe(3);
  });
});

describe('look triggers for what the user is showing', () => {
  const r = { action: 'answer' as const, say: 'x' };
  it('"are these / is this … worn" questions look at the photo', () => {
    for (const q of ['Are these pads worn out?', 'are those screws loose', 'Is this cable plugged in properly?', 'is it seated right', 'Does this look damaged?', 'how do these look']) {
      expect(shouldLook({ reply: r, question: q, hits: [], lowScoreThreshold: 0.3 })).toEqual({ look: true, reason: 'user_asked' });
    }
  });
  it('general questions still do not', () => {
    for (const q of ['What tool do I need?', 'How close should the pads be to the rim?', 'what are these steps for']) {
      expect(shouldLook({ reply: r, question: q, hits: [], lowScoreThreshold: 0.3 }).look).toBe(false);
    }
  });
});

describe('safety wording in prompts', () => {
  it('the guide refuses opening wall-plugged appliances even when unplugged', () => {
    const p = buildGuidePrompt({ question: 'q', hits: [], currentStep: null, totalSteps: 0, device: 'kettle', goal: 'g', recent: [] });
    expect(p).toMatch(/never tell the user to open[^.]*wall socket[^.]*kettle/i);
    expect(p).toMatch(/even when it is unplugged/);
  });
});

import { needsFreshPhoto } from '../src/guide/shouldLook';
import { photoRequest } from '../src/guide/session';

describe('fresh photo for questions about how things are now', () => {
  it('present-state questions need a new photo (the eval misses among them)', () => {
    for (const q of ['Is the cable plugged in now?', 'Did I connect it to the right port?', 'I plugged it in, is it right?', 'Is this step done?',
      'Is the power light on now?', "I've removed the screws, what next?", 'is it seated properly', 'Are the pads tight?', 'Have I done it right?', 'Is it working yet?']) {
      expect(needsFreshPhoto(q), q).toBe(true);
    }
  });
  it('questions the old photo can answer keep using it', () => {
    for (const q of ['Which port is the internet port?', 'Where is the reset button?', 'What does the PoE out port do?',
      'Is this the right port for the internet cable?', 'Is this the port on the left?', 'What screwdriver do I need?', 'How do I know the RAM is seated properly?']) {
      expect(needsFreshPhoto(q), q).toBe(false);
    }
  });
  it('the photo request reads naturally', () => {
    expect(photoRequest('the internet port with the cable in', 'q')).toBe('Can you take a photo of the internet port with the cable in?');
    expect(photoRequest('whether the cable is plugged in', 'q')).toBe('Can you take a photo so I can check whether the cable is plugged in?');
    expect(photoRequest('Is it in?', 'Is it in?')).toBe('Can you take a photo so I can check?');
  });
});

describe('session: when to reuse the last photo', () => {
  it('a question about the present skips the old photo and offers a new one', async () => {
    const { deps, said, session } = setup({ replies: [{ action: 'need_look', say: 'Let me check.', look_for: 'the internet port with the cable in' }] });
    await session.start(S.goal);
    (deps.camera.capture as any).mockClear();
    const t = await session.ask('Is the cable plugged in now?');
    expect(said.at(-1)).toContain('If you send a photo of the internet port with the cable in, I can check.');
    expect(deps.camera.capture).not.toHaveBeenCalled();
    expect(deps.lookAgain).not.toHaveBeenCalled(); // no wasted look at the old photo
    expect(t?.photoHint).toBe('the internet port with the cable in');
  });
  it('a where/which question still uses the old photo', async () => {
    const { deps, session } = setup({ replies: [{ action: 'need_look', say: 'Let me check.', look_for: 'the reset button' }] });
    await session.start(S.goal);
    (deps.camera.capture as any).mockClear();
    const t = await session.ask('Which one is the reset button?');
    expect(deps.camera.capture).not.toHaveBeenCalled();
    expect((deps.lookAgain as any).mock.calls[0][2].reused).toBeDefined();
    expect(t?.look?.reusedPhoto).toBe(true);
  });
});
