import { describe, expect, it } from 'vitest';
import { splitSentences, wordTimes } from '../src/voice/timing';

describe('splitSentences', () => {
  it('splits on sentence ends and keeps offsets into the full text', () => {
    const t = 'This looks like a kettle. First, unplug it! Step one. Remove the lid';
    const parts = splitSentences(t);
    expect(parts.map((p) => p.text)).toEqual(['This looks like a kettle.', 'First, unplug it!', 'Step one.', 'Remove the lid']);
    for (const p of parts) expect(t.slice(p.at, p.at + p.text.length)).toBe(p.text);
  });
  it('returns nothing for blank text', () => {
    expect(splitSentences('   ')).toEqual([]);
  });
});

describe('wordTimes', () => {
  it('gives each word its offset and a rising fraction of the sentence', () => {
    const w = wordTimes('Undo the two screws.');
    expect(w.map((x) => x.at)).toEqual([0, 5, 9, 13]);
    expect(w[0].frac).toBe(0);
    for (let i = 1; i < w.length; i++) expect(w[i].frac).toBeGreaterThan(w[i - 1].frac);
    expect(w.at(-1)!.frac).toBeLessThan(1);
  });
});
