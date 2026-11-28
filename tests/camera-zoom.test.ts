import { describe, expect, it } from 'vitest';
import { cropFor } from '../src/camera';

describe('digital zoom crop', () => {
  it('1x (or less) keeps the whole frame', () => {
    expect(cropFor(1440, 1920, 1)).toEqual({ sx: 0, sy: 0, sw: 1440, sh: 1920 });
    expect(cropFor(1440, 1920, 0.5)).toEqual({ sx: 0, sy: 0, sw: 1440, sh: 1920 });
  });
  it('2x sends the centred half in each direction, as the preview shows it', () => {
    expect(cropFor(1440, 1920, 2)).toEqual({ sx: 360, sy: 480, sw: 720, sh: 960 });
  });
  it('keeps the frame shape', () => {
    const c = cropFor(1920, 1440, 3);
    expect(c.sw / c.sh).toBeCloseTo(1920 / 1440);
    expect(c.sx + c.sw / 2).toBeCloseTo(960);
  });
});
