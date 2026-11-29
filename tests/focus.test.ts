// Ported from Apratim's origin/apratim-ui (tests/focus.test.ts): highlights picked on the device, boxes named after
// the plan, "where is" on the device, and several similar items.
import { describe, expect, it, vi } from 'vitest';
import { addMarks, applyChoice, defaultMarks, matchChoice, namedMarks, pickMarks } from '../src/guide/focus';
import { buildSheet } from '../src/guide/prompt';
import { parseSceneMap } from '../src/scene/look';
import { parseGuideReply } from '../src/guide/guide';
import { createSession, introLine, type SessionDeps } from '../src/guide/session';
import { chunkScene } from '../src/rag/chunk';
import type { Focus, Frame, GuideReply, SceneMap, Step } from '../src/types';

const box: Focus['box'] = [10, 10, 20, 20];
const m = (label: string, id?: string): Focus => ({ label, box, ...(id ? { id } : {}) });
const step = (n: number, instruction: string, partIds: string[] = []): Step => ({ n, instruction, partIds, fastenerIds: [], doneWhen: 'done' });

/** Two extinguishers on a wall: the photo from the live run. */
function extinguishers(): SceneMap {
  const water = [step(1, 'Check the fire is small and you have a way out.'), step(2, 'Pull the water extinguisher safety pin.', ['p1']), step(3, 'Aim the hose at the base of the fire.', ['p4'])];
  const co2 = [step(1, 'Check the fire is small and you have a way out.'), step(2, 'Pull the CO2 safety pin and break the seal.', ['p2']), step(3, 'Hold the horn by its handle, it gets very cold.', ['p3'])];
  return {
    id: 's', goal: 'how do I use this', device: 'Water extinguisher', summary: 'Two extinguishers on a wall. Tell me which one you are using.', version: 1, createdAt: 0,
    parts: [
      { id: 'p1', name: 'Water extinguisher safety pin', where: 'top of the red one', purpose: 'locks the lever', of: 'c1' },
      { id: 'p2', name: 'CO2 safety pin and seal', where: 'top of the black one, by the handle', purpose: 'locks the lever', of: 'c2' },
      { id: 'p3', name: 'CO2 horn', where: 'black cone on the right', purpose: 'aims the gas', of: 'c2' },
      { id: 'p4', name: 'Water hose', where: 'left side', purpose: 'aims the water', of: 'c1' },
      { id: 'p5', name: 'Wall bracket', where: 'behind both', purpose: 'holds them', },
    ],
    fasteners: [], hazards: ['Do not use water on electrical fires'], unsure: [],
    notes: [{ q: 'Which one for electrical fires?', a: 'The CO2 one.' }],
    choices: [
      { id: 'c1', label: 'Water extinguisher', tell: 'the red one on the left', aliases: ['water', 'red one', 'left one'], device: 'Red 9 litre water extinguisher', steps: water, notes: [{ q: 'How far away?', a: 'About three metres.' }] },
      { id: 'c2', label: 'CO2 extinguisher', tell: 'the black one on the right, with a horn', aliases: ['carbon dioxide', 'black one', 'right one'], device: 'Black 2 kg CO2 extinguisher', steps: co2, notes: [{ q: 'How far away?', a: 'One to two metres.' }] },
    ],
    chosen: 'c1',
    steps: water,
  };
}
const boxes: Focus[] = [m('Water extinguisher', 'c1'), m('CO2 extinguisher', 'c2'), m('Water extinguisher safety pin', 'p1'), m('CO2 safety pin and seal', 'p2'), m('CO2 horn', 'p3'), m('Water hose', 'p4')];


describe('highlights picked on the device', () => {
  const sc = { ...extinguishers(), chosen: 'c2', chosenByUser: true };
  it('the part the question names, never the other item\'s', () => {
    expect(pickMarks({ scene: sc, marks: boxes, heard: 'where is the safety pin?', said: '' }).map((x) => x.id)).toEqual(['p2']);
  });
  it('else the part the reply names, not the whole item', () => {
    expect(pickMarks({ scene: sc, marks: boxes, heard: 'what do I do first on the CO2 one?', said: 'Pull the safety pin and break the seal.' }).map((x) => x.id)).toEqual(['p2']);
  });
  it('"it" carries the previous highlight', () => {
    expect(pickMarks({ scene: sc, marks: boxes, heard: 'how hard do I pull it?', said: 'Firmly.', previous: [boxes[3]] }).map((x) => x.id)).toEqual(['p2']);
  });
  it('an unclear question lights up every candidate', () => {
    expect(namedMarks([m('Upper pin'), m('Lower pin')], 'the pin').map((x) => x.label)).toEqual(['Upper pin', 'Lower pin']);
    expect(namedMarks([m('Safety pin and seal'), m('Safety pin')], 'pull the safety pin').map((x) => x.label)).toEqual(['Safety pin']);
    expect(namedMarks([m('Power port')], 'which port?')).toEqual([]);
  });
  it('with no answer to show: the items until the user picks, then the step\'s parts', () => {
    const before = extinguishers();
    expect(defaultMarks(before, boxes, before.steps[1]).map((x) => x.id)).toEqual(['c1', 'c2']);
    expect(defaultMarks(sc, boxes, sc.choices![1].steps[2]).map((x) => x.id)).toEqual(['p3']);
  });
  it('boxes are kept per photo; a cloud highlight naming a known part takes its place', () => {
    const a = { base64: 'a' } as Frame;
    let k = addMarks(null, a, [m('CO2 horn', 'p3')]);
    k = addMarks(k, a, [{ label: 'CO2 horn', box: [1, 1, 5, 5] }, m('Gauge')]);
    expect(k.marks).toEqual([{ label: 'CO2 horn', box: [1, 1, 5, 5], id: 'p3' }, m('Gauge')]);
    expect(addMarks(k, { base64: 'b' } as Frame, [m('Fan')]).marks).toEqual([m('Fan')]);
  });
});

describe('parsing', () => {
  it('the guide reply keeps a photo hint', () => {
    expect(parseGuideReply('{"action":"answer","say":"Not sure.","photo_hint":"the top"}', 'q').photo_hint).toBe('the top');
  });
});

// main's wiring: the loading screen's boxes reach the session (seedMarks), and shown() reports what to mark.
function setup(scene: SceneMap, replies: GuideReply[] = []) {
  const frame: Frame = { base64: 'x', mimeType: 'image/jpeg', width: 4, height: 3 };
  const deps: SessionDeps = {
    camera: { start: async () => {}, stop: () => {}, active: true, capture: vi.fn(async () => frame) },
    firstLook: vi.fn(async () => structuredClone(scene)),
    lookAgain: vi.fn(async () => ({ answer: 'From the cloud.', addParts: [], updateParts: [], addFasteners: [], steps: [], unsure: [] })),
    mergeUpdate: (s) => s,
    chunkScene,
    retriever: { mode: 'bm25', index: vi.fn(async () => {}), search: vi.fn(async () => []) },
    guide: vi.fn(async () => ({ reply: replies.shift() ?? { action: 'answer' as const, say: 'ok' }, source: 'on_device' as const })),
    shouldLook: (args) => (args.reply.action === 'need_look' ? { look: true, reason: 'model_asked' } : { look: false }),
    sceneModel: { generateContent: vi.fn() } as never,
    guideModel: { generateContent: vi.fn() } as never,
    speaker: { speaking: false, cancel() {}, say: async () => {} },
    settings: { lowScoreThreshold: 0.3, maxLooks: 6 },
  };
  return { deps, frame, session: createSession(deps) };
}

describe('session: highlight picked on the device', () => {
  const sc = { ...extinguishers(), chosen: 'c2', chosenByUser: true, choices: undefined };
  it('boxes found before the first look kept the photo are used; the answer marks its part with no cloud call', async () => {
    const { deps, frame, session } = setup(sc, [{ action: 'answer', say: 'Pull the safety pin and break the seal.' }]);
    session.seedMarks(frame, boxes); // the loading screen's findParts call can finish first
    await session.start(sc.goal);
    expect(session.lastPhoto!.marks).toHaveLength(boxes.length);
    const t = await session.ask('what do I pull out first?');
    expect(deps.lookAgain).not.toHaveBeenCalled();
    expect(t!.localMarks!.map((x) => x.label)).toEqual(['CO2 safety pin and seal']);
    expect(session.shown()).toMatchObject({ from: 'device', marks: [{ label: 'CO2 safety pin and seal' }] });
  });
  it('boxes found after the first look are kept too; with no answer about a part, the step is shown', async () => {
    const { frame, session } = setup(sc, [{ action: 'answer', say: 'About five seconds.' }]);
    await session.start(sc.goal);
    session.seedMarks(frame, boxes);
    expect(session.lastPhoto!.marks).toHaveLength(boxes.length);
    await session.ask('how long does it last?');
    expect(session.shown()!.from).toBe('step');
  });
  it('a "done" reply never covers the next step with the photo, even when its wording names a part', async () => {
    // From a live run: "Okay, step 2 done." showed the photo with the battery marked instead of step 3.
    const { frame, session } = setup(sc, [{ action: 'step_done', say: 'Good, the CO2 safety pin is out.' }]);
    session.seedMarks(frame, boxes);
    await session.start(sc.goal);
    const t = await session.ask('I pulled it out, that step is finished');
    expect(session.state.currentStep).toBe(2);
    expect(t!.localMarks).toBeUndefined();
    expect(session.shown()!.from).toBe('step');
  });
  it("a look's highlight is remembered, so a follow-up about \"it\" marks that part", async () => {
    // From a live run: "where is the battery connector?" then "how do I disconnect it?" marked the whole battery.
    const seeds = boxes.filter((b) => b.id !== 'p3'); // the horn was not boxed on the loading screen
    const { deps, frame, session } = setup(sc, [
      { action: 'need_look', say: 'Let me check.', look_for: 'the horn' },
      { action: 'answer', say: 'Hold the horn by its handle.' },
    ]);
    session.seedMarks(frame, seeds);
    await session.start(sc.goal);
    (deps.lookAgain as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      answer: 'It is the black cone, highlighted.', addParts: [], updateParts: [], addFasteners: [], steps: [], unsure: [],
      highlights: [{ label: 'CO2 horn', box: [1, 1, 5, 5] }],
    });
    await session.ask('where is the horn?');
    expect(session.lastPhoto!.marks.map((x) => x.label)).toContain('CO2 horn');
    const t = await session.ask('how do I hold it?');
    expect(t!.localMarks!.map((x) => x.label)).toEqual(['CO2 horn']);
    expect(session.shown()).toMatchObject({ from: 'device', marks: [{ label: 'CO2 horn' }] });
  });
});

// ---------- from apratim-ui: boxes named after the plan, "where is" on the device ----------
// main's locate returns boxes by id; the fake answers with the boxes the test knows for the items asked about.
function setupLocate(scene: SceneMap, replies: GuideReply[] = [], found: Focus[] = boxes) {
  const said: string[] = [];
  const frame: Frame = { base64: 'x', mimeType: 'image/jpeg', width: 4, height: 3 };
  const deps: SessionDeps = {
    camera: { start: async () => {}, stop: () => {}, active: true, capture: vi.fn(async () => frame) },
    firstLook: vi.fn(async () => structuredClone(scene)),
    lookAgain: vi.fn(async () => ({ answer: 'From the cloud.', addParts: [], updateParts: [], addFasteners: [], steps: [], unsure: [] })),
    mergeUpdate: (s) => s,
    chunkScene,
    retriever: { mode: 'bm25', index: vi.fn(async () => {}), search: vi.fn(async () => []) },
    guide: vi.fn(async () => ({ reply: replies.shift() ?? { action: 'answer' as const, say: 'ok' }, source: 'on_device' as const })),
    shouldLook: (args) => (/^where/i.test(args.question) ? { look: true, reason: 'location' } : args.reply.action === 'need_look' ? { look: true, reason: 'model_asked' } : { look: false }),
    sceneModel: { generateContent: vi.fn() } as never,
    guideModel: { generateContent: vi.fn() } as never,
    locate: vi.fn(async (_f: Frame, items: { id: string }[]) =>
      Object.fromEntries(found.filter((b) => b.id && items.some((i) => i.id === b.id)).map((b) => [b.id!, b.box]))),
    speaker: { speaking: false, cancel() {}, say: async (t: string) => { said.push(t); } },
    settings: { lowScoreThreshold: 0.3, maxLooks: 6 },
  };
  return { deps, said, session: createSession(deps) };
}

describe('session: boxes named after the plan', () => {
  const sc = { ...extinguishers(), chosen: 'c2', chosenByUser: true, steps: extinguishers().choices![1].steps };
  it('the first look boxes the plan by name, with ids', async () => {
    const { session } = setupLocate(sc);
    await session.start('g');
    await session.whenBoxed();
    expect(session.lastPhoto!.marks.every((x) => x.id)).toBe(true);
    // Another item's parts are not asked for (only the parts in use, and the items themselves).
    expect(session.lastPhoto!.marks.map((x) => x.id)).not.toContain('p1');
  });
  it('"where is the pin?" on a boxed part answers on the device, no cloud call', async () => {
    const { session, deps } = setupLocate(sc, [{ action: 'need_look', say: 'Let me check.', look_for: 'pin' }]);
    await session.start('g');
    await session.whenBoxed();
    const t = await session.ask('where is the safety pin?');
    expect(deps.lookAgain).not.toHaveBeenCalled();
    expect(t?.localMarks?.map((x) => x.id)).toEqual(['p2']);
    expect(t?.said).toBe("It's highlighted on the photo: the CO2 safety pin and seal, top of the black one, by the handle.");
    expect(session.shown()).toMatchObject({ from: 'device', marks: [{ id: 'p2' }] });
  });
  it('"where is" about a part not boxed still asks the cloud', async () => {
    const { session, deps } = setupLocate(sc, [{ action: 'answer', say: 'It is on the right.', kind: 'location' }], boxes.filter((b) => b.id !== 'p3'));
    await session.start('g');
    await session.whenBoxed();
    await session.ask('where is the horn?');
    expect(deps.lookAgain).toHaveBeenCalledOnce();
  });
  it('"where is" about a plan part that is not boxed asks the cloud, even when a part with a shorter name is', async () => {
    // From a live run: "where is the battery connector?" with only the battery boxed marked the whole battery.
    const s2 = structuredClone(sc);
    s2.parts.push({ id: 'p7', name: 'CO2 horn handle', where: 'on the horn', purpose: 'to hold it', of: 'c2' });
    const { session, deps } = setupLocate(s2, [{ action: 'answer', say: 'On the horn.', kind: 'location' }]);
    await session.start('g');
    await session.whenBoxed();
    expect(session.lastPhoto!.marks.map((x) => x.id)).toContain('p3'); // the horn is boxed, its handle is not
    const t = await session.ask('where is the horn handle?');
    expect(deps.lookAgain).toHaveBeenCalledOnce();
    expect(t?.localMarks).toBeUndefined();
  });
  it('a part that is not on the photo gets a photo offer, not a cloud call', async () => {
    const s2 = structuredClone(sc);
    s2.parts.push({ id: 'p6', name: 'Pressure gauge', where: 'top', purpose: 'shows pressure', of: 'c2' });
    const { session, deps } = setupLocate(s2);
    await session.start('g');
    await session.whenBoxed();
    const t = await session.ask('what should the pressure gauge read?');
    expect(deps.lookAgain).not.toHaveBeenCalled();
    expect(t?.photoHint).toBe('the Pressure gauge');
  });
  it('a step change boxes the new step\'s parts that are missing', async () => {
    const { session, deps } = setupLocate(sc, [], boxes.filter((b) => b.id !== 'p3'));
    await session.start('g');
    await session.whenBoxed();
    (deps.locate as ReturnType<typeof vi.fn>).mockClear();
    await session.ask('next');
    await session.whenBoxed();
    expect(deps.locate).toHaveBeenCalledOnce(); // step 3 holds the horn, which was not found
    expect((deps.locate as ReturnType<typeof vi.fn>).mock.calls[0][1].map((i: { id: string }) => i.id)).toContain('p3');
  });
});

// ---------- from apratim-ui: several similar items ----------
describe('several similar items', () => {
  const sc = extinguishers();
  it('the user says which one, in their own words', () => {
    expect(matchChoice(sc.choices, "I'm using the CO2 one")?.id).toBe('c2');
    expect(matchChoice(sc.choices, 'the carbon dioxide one')?.id).toBe('c2');
    expect(matchChoice(sc.choices, 'I have the CO₂')?.id).toBe('c2');
    expect(matchChoice(sc.choices, 'the red one')?.id).toBe('c1');
  });
  it('comparing, asking which, or naming neither picks nothing', () => {
    expect(matchChoice(sc.choices, 'which one should I use?')).toBeNull();
    expect(matchChoice(sc.choices, 'is the water one better?')).toBeNull();
    expect(matchChoice(sc.choices, 'the extinguisher')).toBeNull();
    expect(matchChoice(sc.choices, 'water and CO2')).toBeNull();
  });
  it('the job sheet and the search notes follow the chosen item', () => {
    const chosen = applyChoice(sc, 'c2');
    const sheet = buildSheet(chosen);
    expect(sheet).toContain('The user is using the CO2 extinguisher');
    expect(sheet).toContain('One to two metres');
    expect(sheet).not.toContain('About three metres');
    expect(sheet).not.toContain('Water hose');
    expect(chunkScene(chosen).some((c) => c.text.includes('Water extinguisher safety pin'))).toBe(false);
  });
  it('a scene with choices takes the first one\'s steps and device', () => {
    const raw = JSON.stringify({
      device: 'Two extinguishers', summary: 'Two on a wall.', steps: [], hazards: [], unsure: [], notes: [], fasteners: [],
      parts: [{ id: 'p1', name: 'CO2 horn', where: 'right', purpose: 'aims', of: 'c2' }, { id: 'p2', name: 'Bracket', where: 'wall', purpose: 'holds', of: 'c9' }],
      choices: [
        { label: 'Water extinguisher', tell: 'red', aliases: ['water'], device: 'Red water extinguisher', steps: [{ n: 1, instruction: 'Pull the pin.', partIds: [], fastenerIds: [], doneWhen: 'out' }], notes: [] },
        { label: 'CO2 extinguisher', tell: 'black', aliases: ['co2'], device: 'Black CO2 extinguisher', steps: [{ n: 1, instruction: 'Hold the horn.', partIds: ['p1'], fastenerIds: [], doneWhen: 'held' }], notes: [{ q: 'Cold?', a: 'Yes.' }] },
      ],
    });
    const s = parseSceneMap(raw, 'use it');
    expect(s.chosen).toBe('c1');
    expect(s.device).toBe('Red water extinguisher');
    expect(s.steps[0].instruction).toBe('Pull the pin.');
    expect(s.choices?.[1].steps[0].partIds).toEqual(['p1']);
    expect(s.parts[0].of).toBe('c2');
    expect(s.parts[1].of).toBeUndefined(); // unknown choice id dropped
  });
  it('one item alone is not a choice', () => {
    const raw = JSON.stringify({ device: 'Kettle', steps: [{ n: 1, instruction: 'Unplug it.', partIds: [], fastenerIds: [], doneWhen: 'x' }], parts: [], fasteners: [], hazards: [], unsure: [], notes: [],
      choices: [{ label: 'Kettle', tell: '', aliases: [], device: 'Kettle', steps: [{ n: 1, instruction: 'Other.', partIds: [], fastenerIds: [], doneWhen: 'x' }] }] });
    const s = parseSceneMap(raw, 'g');
    expect(s.choices).toBeUndefined();
    expect(s.steps[0].instruction).toBe('Unplug it.');
  });
  it('the intro without choices is unchanged', () => {
    expect(introLine({ device: 'kettle', hazards: [] } as never, null)).toBe('This looks like kettle. Tell me what you would like to do first.');
  });
});

describe('session: choosing an item on the device', () => {
  it('the intro asks which one; the photo shows both items marked', async () => {
    const { session, said, deps } = setupLocate(extinguishers());
    await session.start('how do I use this');
    await session.whenBoxed();
    expect(said[0]).toContain('Which one are you using, the Water extinguisher or the CO2 extinguisher?');
    expect(said[0]).toContain("Until you say, I'll go with the Water extinguisher.");
    expect(said[0]).not.toContain('Tell me which');
    expect((deps.locate as ReturnType<typeof vi.fn>).mock.calls[0][1].slice(0, 2).map((i: { id: string }) => i.id)).toEqual(['c1', 'c2']);
    expect(session.shown()?.marks.map((x) => x.id)).toEqual(['c1', 'c2']);
  });
  it('"I\'m using the CO2 one" switches the steps on the device and marks it', async () => {
    const { session, said, deps } = setupLocate(extinguishers());
    await session.start('g');
    await session.whenBoxed();
    const t = await session.ask("I'm using the CO2 one");
    expect(deps.guide).not.toHaveBeenCalled();
    expect(deps.lookAgain).not.toHaveBeenCalled();
    expect(session.state.scene?.chosen).toBe('c2');
    expect(session.state.scene?.steps[1].instruction).toContain('CO2 safety pin');
    expect(said.at(-1)).toMatch(/^Okay, the CO2 extinguisher\. .*Step one\./);
    expect(t?.localMarks?.map((x) => x.id)).toEqual(['c2']);
    expect(session.shown()?.from).toBe('device');
  });
  it('a choice with a question goes on to the guide with the new plan', async () => {
    const { session, deps } = setupLocate(extinguishers(), [{ action: 'answer', say: 'Pull the safety pin and break the seal.' }]);
    await session.start('g');
    await session.whenBoxed();
    const t = await session.ask('how do I start with the CO2 one');
    expect((deps.guide as ReturnType<typeof vi.fn>).mock.calls[0][1].sheet).toContain('The user is using the CO2 extinguisher');
    expect(t?.said).toMatch(/^Okay, the CO2 extinguisher\./);
    expect(t?.localMarks?.map((x) => x.id)).toEqual(['p2']);
  });
  it('voice commands still come first ("next" is not a choice)', async () => {
    const { session, deps } = setupLocate(extinguishers());
    await session.start('g');
    await session.ask('next');
    expect(session.state.currentStep).toBe(2);
    expect(session.state.scene?.chosenByUser).toBeFalsy();
    expect(deps.guide).not.toHaveBeenCalled();
  });
});
