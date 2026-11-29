import { describe, expect, it, vi } from 'vitest';
import { normalizeUtterance, parseCommand } from '../src/guide/commands';
import { splitStepReading } from '../src/ui/step-text';
import { createSession, type SessionDeps } from '../src/guide/session';
import { shouldLook } from '../src/guide/shouldLook';
import type { SceneMap } from '../src/types';
import scene from './fixtures/scene.json';

const S = scene as unknown as SceneMap;

describe('parseCommand', () => {
  const cases: [string, ReturnType<typeof parseCommand>][] = [
    ['Next', 'next'], ['next step please', 'next'], ['Okay Glance, next.', 'next'], ['move on', 'next'],
    ['go back', 'back'], ['Previous step.', 'back'],
    ['repeat that', 'repeat'], ['Say that again?', 'repeat'], ['pardon', 'repeat'],
    ['Where am I?', 'where'], ["what's the current step", 'where'], ['what step am I on', 'where'],
    ['slow down', 'slower'], ['speak faster please', 'faster'],
    ['stop', 'stop'], ['Be quiet!', 'stop'],
    ['help', 'help'], ['what can I say', 'help'],
    ['done', 'done'], ['Done done.', 'done'], ["I'm done", 'done'], ['okay, finished', 'done'], ['all done', 'done'],
  ];
  it.each(cases)('%s -> %s', (text, cmd) => expect(parseCommand(text)).toBe(cmd));

  it('leaves real questions to the guide', () => {
    for (const q of [
      "what's next after the fan", 'which screw do I remove next', 'can I go back to using the old SSD',
      'repeat the warning about the battery', 'where is the SIM tray', 'stop the fan from spinning how',
      'is this the right connector', 'is it done', 'how do I know when it is done', '',
    ]) expect(parseCommand(q)).toBeNull();
  });

  it('normalises fillers and punctuation', () => {
    expect(normalizeUtterance('Hey Glance, NEXT step, please!')).toBe('next step');
  });
});

function setup() {
  const said: string[] = [];
  const voice = { slower: vi.fn(), faster: vi.fn() };
  const cancel = vi.fn();
  const deps: SessionDeps = {
    camera: { start: async () => {}, stop: () => {}, active: true, capture: vi.fn(async () => ({ base64: 'x', mimeType: 'image/jpeg' as const, width: 1, height: 1 })) },
    firstLook: vi.fn(async () => structuredClone(S)),
    lookAgain: vi.fn(),
    mergeUpdate: vi.fn((s: SceneMap) => s),
    chunkScene: vi.fn(() => []),
    retriever: { mode: 'bm25', index: vi.fn(async () => {}), search: vi.fn(async () => []) },
    guide: vi.fn(async () => ({ reply: { action: 'answer' as const, say: 'From Nano.' }, source: 'on_device' as const })),
    shouldLook,
    sceneModel: { generateContent: vi.fn() } as any,
    guideModel: { generateContent: vi.fn() } as any,
    speaker: { speaking: false, cancel, say: async (t: string) => { said.push(t); } },
    settings: { lowScoreThreshold: 0.25, maxLooks: 12 },
    voice,
  };
  return { deps, said, voice, cancel, session: createSession(deps) };
}

describe('session voice commands', () => {
  it('next/back move the step without calling the guide', async () => {
    const { deps, said, session } = setup();
    await session.start(S.goal);
    const t = await session.ask('next');
    expect(session.state.currentStep).toBe(2);
    expect(said.at(-1)).toBe(`Okay, next step. Step 2. ${S.steps[1].instruction}`);
    expect(t).toMatchObject({ source: 'rules', heard: 'next' });
    // The conversation shows Glance's side; the step card shows the step being read.
    expect(splitStepReading(t!.said, S.steps[1].instruction).rest).toBe('Okay, next step.');
    const b = await session.ask('go back');
    expect(session.state.currentStep).toBe(1);
    expect(splitStepReading(b!.said, S.steps[0].instruction).rest).toBe('Going back.');
    await session.ask('back');
    expect(said.at(-1)).toBe("You're on the first step.");
    expect(deps.guide).not.toHaveBeenCalled();
  });

  it('"done" moves on with no model, reads the next step from the plan and offers a photo', async () => {
    const { deps, said, session } = setup();
    await session.start(S.goal);
    const t = await session.ask('done done');
    expect(session.state.currentStep).toBe(2);
    expect(said.at(-1)).toBe(`Okay, step 1 done. Step 2. ${S.steps[1].instruction}`);
    // The conversation shows the confirmation; the step card shows the step being read.
    expect(splitStepReading(t!.said, S.steps[1].instruction).rest).toBe('Okay, step 1 done.');
    expect(t).toMatchObject({ source: 'rules', action: 'step_done', photoHint: 'what you just finished' });
    // The check photo is about the step just finished, not the one Glance moved on to.
    expect(t!.photoAsk).toEqual({ lookFor: `whether step 1 is done (${S.steps[0].instruction.replace(/[.\s]+$/, '')})`, question: 'Is step 1 done?' });
    await session.ask("I'm done");
    expect(session.state.currentStep).toBe(3);
    expect(deps.guide).not.toHaveBeenCalled();
    expect(deps.lookAgain).not.toHaveBeenCalled();
  });

  it('next at the last step says so', async () => {
    const { said, session } = setup();
    await session.start(S.goal);
    for (let i = 0; i < S.steps.length + 2; i++) await session.ask('next');
    expect(session.state.currentStep).toBe(S.steps.length);
    expect(said.at(-1)).toMatch(/last step/);
  });

  it('repeat says the last reply again, where am I gives the step', async () => {
    const { said, session } = setup();
    await session.start(S.goal);
    await session.ask('which screwdriver do I need');
    await session.ask('repeat that');
    expect(said.at(-1)).toBe('Sure, again. From Nano.');
    // Twice: still the original line, not "Sure, again. Sure, again. ...".
    await session.ask('repeat');
    expect(said.at(-1)).toBe('Sure, again. From Nano.');
    await session.ask('where am I');
    expect(said.at(-1)).toMatch(new RegExp(`^You're on step 1 of ${S.steps.length}\.`));
    // Repeating a step reading still shows something in the conversation.
    await session.ask('next');
    const r = await session.ask('repeat');
    expect(splitStepReading(r!.said, S.steps[1].instruction).rest).toBe('Sure, again. Okay, next step.');
  });

  it('slower/faster/stop/help', async () => {
    const { said, voice, cancel, session } = setup();
    await session.start(S.goal);
    await session.ask('slow down');
    expect(voice.slower).toHaveBeenCalledOnce();
    await session.ask('faster');
    expect(voice.faster).toHaveBeenCalledOnce();
    const n = said.length;
    await session.ask('stop');
    expect(cancel).toHaveBeenCalled();
    expect(said.length).toBe(n); // stop is silent
    await session.ask('help');
    expect(said.at(-1)).toMatch(/next, back, repeat/);
  });

  // origin/apratim: "a command drops a pending photo offer" (session.pendingLook). Here (from apratim-ui) a photo is
  // only offered: Glance never waits on the camera, so a command right after an offer just runs, with no cloud look.
  it('a command after a photo offer moves on without a cloud look', async () => {
    const { deps, session } = setup();
    (deps.guide as any).mockResolvedValueOnce({ reply: { action: 'need_look', say: 'Let me check.' }, source: 'on_device' });
    await session.start(S.goal);
    const t = await session.ask('is it plugged in now'); // about the present: a new photo is offered, not waited for
    expect(t?.photoHint).toBeTruthy();
    await session.ask('next');
    expect(session.state.photoOf).toBeUndefined();
    expect(session.state.currentStep).toBe(2);
    expect(deps.lookAgain).not.toHaveBeenCalled();
    expect(deps.camera.capture).toHaveBeenCalledTimes(1); // the first look only
  });
});
