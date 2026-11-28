import { describe, expect, it } from 'vitest';
import { localFocus, namedMark, rememberMarks } from '../src/ui/local-focus';
import type { Focus, Frame } from '../src/types';

const box: Focus['box'] = [10, 10, 20, 20];
const m = (label: string): Focus => ({ label, box });
const marks = [m('router'), m('Power port'), m('Internet port'), m('LAN port 2'), m('RESET/WPS button'), m('USB-C charging port')];

describe('local highlight (on-device answers)', () => {
  it('picks the part the question names', () => {
    expect(namedMark(marks, 'where is the reset button?')?.label).toBe('RESET/WPS button');
    expect(namedMark(marks, 'which one is the internet port')?.label).toBe('Internet port');
    expect(namedMark(marks, 'where is the charging port?')?.label).toBe('USB-C charging port');
  });
  it('a vague word alone, or a tie, picks nothing', () => {
    expect(namedMark(marks, 'which port?')).toBeNull();
    expect(namedMark([m('Upper pin'), m('Lower pin')], 'the pin')).toBeNull(); // equal fit: a real tie
    expect(namedMark(marks, 'what screwdriver do I need?')).toBeNull();
  });
  it('the closer label wins a tie on shared words', () => {
    expect(namedMark([m('Safety pin and seal'), m('Safety pin')], 'pull the safety pin')?.label).toBe('Safety pin');
  });
  it('falls back to the part the answer names', () => {
    expect(localFocus(marks, 'what do I plug in first?', 'Plug the power adapter into the power port first.')?.label).toBe('Power port');
    expect(localFocus(marks, 'how long does it take?', 'About five minutes.')).toBeNull();
  });
  it('remembers marks per photo', () => {
    const a = { base64: 'a' } as Frame;
    const b = { base64: 'b' } as Frame;
    let k = rememberMarks(null, a, [m('Power port')]);
    k = rememberMarks(k, a, [m('Reset button'), m('power port')]);
    expect(k.marks.map((x) => x.label)).toEqual(['power port', 'Reset button']);
    k = rememberMarks(k, b, [m('Fan')]);
    expect(k).toEqual({ frame: b, marks: [m('Fan')] });
  });
});
