import { describe, expect, it } from 'vitest';
import { splitStepReading } from '../src/ui/step-text';

const step = 'Unplug the power base from the wall socket and let the kettle cool down.';

describe('splitStepReading', () => {
  it('drops the step reading at the end of the intro', () => {
    const intro = `This is a kettle seen from the side. That is six steps. Be careful: risk of shock. Step one. ${step}`;
    const r = splitStepReading(intro, step);
    expect(r.rest).toBe('This is a kettle seen from the side. That is six steps. Be careful: risk of shock.');
    expect(intro.slice(r.stepAt)).toBe(`Step one. ${step}`);
  });

  it('a line that only reads the step leaves nothing (moving to a step)', () => {
    expect(splitStepReading(`Step 2. ${step}`, step)).toEqual({ rest: '', stepAt: 0 });
  });

  it('ignores case and punctuation differences in the instruction', () => {
    expect(splitStepReading('Ok. Step three. unplug the power base from the wall socket, and let the kettle cool down', step).rest).toBe('Ok.');
  });

  it('keeps the text when the step part is not this step, or there is none', () => {
    expect(splitStepReading('Step two. Remove the lid.', step)).toEqual({ rest: 'Step two. Remove the lid.', stepAt: -1 });
    expect(splitStepReading('Check the socket has power.', step).stepAt).toBe(-1);
    expect(splitStepReading(`Step one. ${step}`, undefined).stepAt).toBe(-1);
  });

  it('only a trailing reading counts, not a step mentioned mid-sentence', () => {
    const t = `In step one you unplug it. Step one. ${step}`;
    expect(splitStepReading(t, step).rest).toBe('In step one you unplug it.');
  });
});
