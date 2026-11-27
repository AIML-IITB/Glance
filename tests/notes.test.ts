import { describe, expect, it } from 'vitest';
import { parseNotes, parseSceneMap, parseSceneUpdate } from '../src/scene/look';
import { mergeUpdate } from '../src/scene/merge';
import { chunkScene } from '../src/rag/chunk';
import { buildGuidePrompt, buildSheet, MAX_SHEET } from '../src/guide/prompt';
import { focusIds } from '../src/ui/render';
import type { SceneMap, Turn } from '../src/types';
import scene from './fixtures/scene.json';

const S = scene as unknown as SceneMap;

describe('notes (likely questions written by the cloud)', () => {
  it('parses, drops junk and duplicates, caps at 25', () => {
    expect(parseNotes([{ q: 'What is the pin for?', a: 'It stops accidental spraying.' }, { q: 'what is the pin for?', a: 'dup' }, { q: '', a: 'x' }, 'junk'])).toEqual([
      { q: 'What is the pin for?', a: 'It stops accidental spraying.' },
    ]);
    expect(parseNotes(Array.from({ length: 40 }, (_, i) => ({ q: `q${i}`, a: 'a' })))).toHaveLength(25);
    expect(parseNotes(undefined)).toEqual([]);
  });
  it('first look and look again carry notes; merge replaces same question', () => {
    const m = parseSceneMap(JSON.stringify({ device: 'CO2 extinguisher', parts: [], fasteners: [], steps: [], hazards: [], unsure: [], notes: [{ q: 'How far away?', a: 'About two metres.' }] }), 'use it');
    expect(m.notes).toEqual([{ q: 'How far away?', a: 'About two metres.' }]);
    const u = parseSceneUpdate(JSON.stringify({ answer: 'ok', notes: [{ q: 'how far away?', a: 'One to two metres.' }, { q: 'Is the horn cold?', a: 'Yes, do not hold it.' }] }));
    const merged = mergeUpdate(m, u);
    expect(merged.notes).toEqual([{ q: 'how far away?', a: 'One to two metres.' }, { q: 'Is the horn cold?', a: 'Yes, do not hold it.' }]);
    expect(parseSceneUpdate('{"answer":"ok"}').notes).toBeUndefined();
  });
  it('become note chunks for retrieval', () => {
    const c = chunkScene({ ...S, notes: [{ q: 'What if it does not spray', a: 'Check the pin is out' }] }).find((x) => x.kind === 'note');
    expect(c).toMatchObject({ id: 'note:0', text: 'Question: What if it does not spray. Answer: Check the pin is out.' });
  });
});

describe('job sheet for the on-device guide', () => {
  it('lists every step and part, and the notes, within the cap', () => {
    const sheet = buildSheet({ ...S, notes: [{ q: 'Q1?', a: 'A1.' }] });
    for (const st of S.steps) expect(sheet).toContain(`${st.n}. ${st.instruction}`);
    expect(sheet).toContain(S.parts[0].name);
    expect(sheet).toContain('Q: Q1? A: A1.');
    const big = buildSheet({ ...S, notes: Array.from({ length: 200 }, (_, i) => ({ q: `question ${i}?`, a: 'a fairly long answer that goes on '.repeat(3) })) });
    expect(big.length).toBeLessThanOrEqual(MAX_SHEET);
  });
  it('goes into the prompt when given', () => {
    const base = { question: 'q', hits: [], currentStep: null, totalSteps: 1, device: 'd', goal: 'g', recent: [] };
    expect(buildGuidePrompt({ ...base, sheet: 'Steps:\n1. Pull the pin' })).toContain('JOB SHEET (the whole job');
    expect(buildGuidePrompt(base)).not.toContain('JOB SHEET (the whole job');
  });
});

describe('focusIds uses the reply and the current step', () => {
  const box = [1, 1, 9, 9] as [number, number, number, number];
  const photo = {
    frame: { base64: '', mimeType: 'image/jpeg' as const, width: 1, height: 1 }, at: 1, reason: 'start' as const, focus: [],
    marks: [
      { id: 'p1', label: 'Safety pin and seal', kind: 'part' as const, box },
      { id: 'p2', label: 'Valve wheel', kind: 'part' as const, box },
      { id: 'p3', label: 'Discharge horn', kind: 'part' as const, box },
    ],
  };
  const turn = (t: Partial<Turn>): Turn => ({ at: 0, heard: 'q', said: 's', action: 'answer', source: 'on_device', chunkIds: [], ms: 0, ...t });
  it('the part Glance told the user to touch', () => {
    expect(focusIds(photo, [turn({ heard: 'how do I use it', said: 'First pull out the safety pin, then turn the wheel.' })])).toEqual(['p1']);
  });
  it('a tie goes to the label that fits better', () => {
    const p2 = { ...photo, marks: [
      { id: 'a', label: 'Valve Wheel and Safety Pin', kind: 'part' as const, box },
      { id: 'b', label: 'Safety Pin and Seal', kind: 'part' as const, box },
    ] };
    expect(focusIds(p2, [turn({ heard: 'what do I pull out first?', said: 'Pull out the metal safety pin from the top handle.' })])).toEqual(['b']);
  });
  it('the question still wins', () => {
    expect(focusIds(photo, [turn({ heard: 'where is the horn', said: 'Pull the safety pin first.' })])).toEqual(['p3']);
  });
  it('otherwise the current step\'s parts', () => {
    expect(focusIds(photo, [turn({ heard: 'next', said: 'Step three.' })], { partIds: ['p2', 'gone'], fastenerIds: [] })).toEqual(['p2']);
  });
});
