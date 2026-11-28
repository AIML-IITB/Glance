import { describe, expect, it } from 'vitest';
import { parseNotes, parseSceneMap, parseSceneUpdate } from '../src/scene/look';
import { mergeUpdate } from '../src/scene/merge';
import { chunkScene } from '../src/rag/chunk';
import { buildGuidePrompt, buildSheet, MAX_SHEET } from '../src/guide/prompt';
import { pickMarks } from '../src/guide/focus';
import type { Focus, SceneMap } from '../src/types';
import scene from './fixtures/scene.json';

const S = scene as unknown as SceneMap;
/** The first mark picked on the device after an answer (src/guide/focus.ts, was localFocus), or null. */
const localFocus = (marks: Focus[], heard: string, said: string) => pickMarks({ scene: S, marks, heard, said })[0] ?? null;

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

// focusIds (origin/apratim) is localFocus on ui-talk-screen: the question first, then the part Glance's reply names.
// Apratim's "current step's parts" fallback is left out there on purpose (on that talk screen the photo replaces the
// step card, so highlighting after every answer would keep hiding the step), so that case is not tested here.
describe('local highlight uses the reply (was focusIds)', () => {
  const box = [1, 1, 9, 9] as [number, number, number, number];
  const marks = [
    { label: 'Safety pin and seal', box },
    { label: 'Valve wheel', box },
    { label: 'Discharge horn', box },
  ];
  it('the part Glance told the user to touch', () => {
    expect(localFocus(marks, 'how do I use it', 'First pull out the safety pin, then turn the wheel.')?.label).toBe('Safety pin and seal');
  });
  it('a tie goes to the label that fits better', () => {
    const m2 = [{ label: 'Valve Wheel and Safety Pin', box }, { label: 'Safety Pin and Seal', box }];
    expect(localFocus(m2, 'what do I pull out first?', 'Pull out the metal safety pin from the top handle.')?.label).toBe('Safety Pin and Seal');
  });
  it('the question still wins', () => {
    expect(localFocus(marks, 'where is the horn', 'Pull the safety pin first.')?.label).toBe('Discharge horn');
  });
});
