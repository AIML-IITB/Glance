import { describe, expect, it } from 'vitest';
import { placeLabels, type Rect } from '../src/ui/labels';

const bounds: Rect = { x: 0, y: 0, w: 400, h: 300 };
const size = (w = 80, h = 18) => ({ w, h });
const overlap = (a: Rect, b: Rect) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

describe('placeLabels', () => {
  it('puts a lone label above-left', () => {
    expect(placeLabels([{ x: 100, y: 100, w: 50, h: 50 }], [size()], bounds)).toEqual(['above-left']);
  });

  it('moves a label that would leave the photo', () => {
    // At the very top, there's no room above: it goes below.
    expect(placeLabels([{ x: 100, y: 0, w: 50, h: 50 }], [size()], bounds)).toEqual(['below-left']);
    // At the right edge, left-aligned would overflow: right-aligned instead.
    expect(placeLabels([{ x: 360, y: 100, w: 40, h: 40 }], [size()], bounds)).toEqual(['above-right']);
  });

  it('never lets two labels overlap (row of ports, like the router photo)', () => {
    const boxes: Rect[] = Array.from({ length: 6 }, (_, i) => ({ x: 20 + i * 60, y: 120, w: 50, h: 40 }));
    const spots = placeLabels(boxes, boxes.map(() => size(90)), bounds);
    const rects = spots.map((s, i) => {
      const b = boxes[i];
      const w = 90, h = 18;
      return s === 'above-left' ? { x: b.x, y: b.y - h, w, h } : s === 'above-right' ? { x: b.x + b.w - w, y: b.y - h, w, h }
        : s === 'below-left' ? { x: b.x, y: b.y + b.h, w, h } : s === 'below-right' ? { x: b.x + b.w - w, y: b.y + b.h, w, h } : null;
    });
    const shown = rects.filter((r): r is Rect => !!r);
    for (let i = 0; i < shown.length; i++) for (let j = i + 1; j < shown.length; j++) expect(overlap(shown[i], shown[j])).toBe(false);
    expect(spots).not.toContain('inside'); // 90px labels don't fit in 50px boxes
  });

  it('hides a label when no spot is free, keeping earlier (more useful) labels', () => {
    const box = { x: 100, y: 100, w: 40, h: 40 };
    const spots = placeLabels([box, box, box, box, box], [size(), size(), size(), size(), size()], bounds);
    // 80px labels on a 40px box: above-right would overlap above-left, so only one above and one below fit.
    expect(spots).toEqual(['above-left', 'below-left', 'hidden', 'hidden', 'hidden']);
    // Labels under half the box width fit on both sides, above and below.
    expect(placeLabels([box, box, box, box], [size(15), size(15), size(15), size(15)], bounds))
      .toEqual(['above-left', 'above-right', 'below-left', 'below-right']);
  });

  it('uses inside only when the label fits inside the box', () => {
    const big = { x: 0, y: 0, w: 400, h: 300 }; // the main object fills the photo
    expect(placeLabels([big], [size()], bounds)).toEqual(['inside']);
  });

  it('can prefer below (talk screen)', () => {
    expect(placeLabels([{ x: 100, y: 100, w: 50, h: 50 }], [size()], bounds, true)).toEqual(['below-left']);
  });
});
