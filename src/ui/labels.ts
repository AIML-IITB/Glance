// Label placement for boxes on a photo, so labels never cover each other.
// Pure layout (placeLabels) plus a small DOM wrapper (declutter) that measures labels and applies the result.

export interface Rect { x: number; y: number; w: number; h: number }

/** Where a label sits relative to its box. 'hidden' means no spot was free: shown on hover or tap only. */
export type Spot = 'above-left' | 'above-right' | 'below-left' | 'below-right' | 'inside' | 'hidden';

const ORDER: Exclude<Spot, 'hidden'>[] = ['above-left', 'above-right', 'below-left', 'below-right', 'inside'];

function rectFor(spot: Exclude<Spot, 'hidden'>, box: Rect, w: number, h: number): Rect {
  switch (spot) {
    case 'above-left': return { x: box.x, y: box.y - h, w, h };
    case 'above-right': return { x: box.x + box.w - w, y: box.y - h, w, h };
    case 'below-left': return { x: box.x, y: box.y + box.h, w, h };
    case 'below-right': return { x: box.x + box.w - w, y: box.y + box.h, w, h };
    case 'inside': return { x: box.x, y: box.y, w, h };
  }
}

const overlaps = (a: Rect, b: Rect, gap = 2) =>
  a.x < b.x + b.w + gap && b.x < a.x + a.w + gap && a.y < b.y + b.h + gap && b.y < a.y + a.h + gap;

const inside = (r: Rect, bounds: Rect) =>
  r.x >= bounds.x && r.y >= bounds.y && r.x + r.w <= bounds.x + bounds.w && r.y + r.h <= bounds.y + bounds.h;

/**
 * Picks a spot for each label, in the given order (the most useful item first gets the first choice).
 * A label must stay on the photo and must not touch another label. `inside` is only used when the label
 * fits inside the box, so it doesn't hide the part it names.
 * `preferBelow` puts the below spots first (the talk screen keeps labels under their box).
 */
export function placeLabels(boxes: Rect[], sizes: { w: number; h: number }[], bounds: Rect, preferBelow = false): Spot[] {
  const order = preferBelow ? (['below-left', 'below-right', 'above-left', 'above-right', 'inside'] as const) : ORDER;
  const placed: Rect[] = [];
  return boxes.map((box, i) => {
    const { w, h } = sizes[i];
    for (const spot of order) {
      if (spot === 'inside' && (w > box.w || h > box.h)) continue;
      const r = rectFor(spot, box, w, h);
      if (!inside(r, bounds)) continue;
      if (placed.some((p) => overlaps(p, r))) continue;
      placed.push(r);
      return spot;
    }
    return 'hidden';
  });
}

const SPOT_STYLE: Record<Exclude<Spot, 'hidden'>, Partial<CSSStyleDeclaration>> = {
  'above-left': { top: '-2px', bottom: 'auto', left: '-2px', right: 'auto', transform: 'translateY(-100%)', borderRadius: '8px 8px 8px 0' },
  'above-right': { top: '-2px', bottom: 'auto', left: 'auto', right: '-2px', transform: 'translateY(-100%)', borderRadius: '8px 8px 0 8px' },
  'below-left': { top: 'auto', bottom: '-2px', left: '-2px', right: 'auto', transform: 'translateY(100%)', borderRadius: '0 8px 8px 8px' },
  'below-right': { top: 'auto', bottom: '-2px', left: 'auto', right: '-2px', transform: 'translateY(100%)', borderRadius: '8px 0 8px 8px' },
  inside: { top: '0', bottom: 'auto', left: '0', right: 'auto', transform: 'none', borderRadius: '6px 0 8px 0' },
};

/**
 * Measures every `.mark-label` in a marks layer and moves each to a free spot (see placeLabels).
 * Call after the marks are rendered; it re-runs by itself when the photo is resized.
 */
export function declutter(layer: HTMLElement, opts: { preferBelow?: boolean } = {}): void {
  const run = () => {
    const marks = [...layer.querySelectorAll<HTMLElement>('.mark')];
    if (!marks.length) return;
    const origin = layer.getBoundingClientRect();
    if (!origin.width || !origin.height) return;
    // Measure with no placement applied, so sizes don't depend on an earlier run.
    const labels = marks.map((m) => m.querySelector<HTMLElement>('.mark-label'));
    marks.forEach((m) => m.classList.remove('label-hidden')); // a hidden label measures 0 wide
    const boxes = marks.map((m) => {
      const r = m.getBoundingClientRect();
      return { x: r.left - origin.left, y: r.top - origin.top, w: r.width, h: r.height };
    });
    const sizes = labels.map((l) => ({ w: l?.offsetWidth ?? 0, h: l?.offsetHeight ?? 0 }));
    const spots = placeLabels(boxes, sizes, { x: 0, y: 0, w: origin.width, h: origin.height }, opts.preferBelow);
    marks.forEach((m, i) => {
      const l = labels[i];
      if (!l) return;
      const spot = spots[i];
      m.classList.toggle('label-hidden', spot === 'hidden');
      m.dataset.spot = spot;
      if (spot !== 'hidden') Object.assign(l.style, SPOT_STYLE[spot]);
    });
  };
  run();
  // The fade-in animation gives each box its own stacking layer, which traps the label's z-index under later
  // boxes. Once a box has faded in, drop the class (it looks the same) so labels sit above every box.
  layer.querySelectorAll<HTMLElement>('.mark.fadein').forEach((m) => {
    const done = () => m.classList.remove('fadein');
    if (typeof m.getAnimations === 'function' && m.getAnimations().length === 0) done();
    else m.addEventListener('animationend', done, { once: true });
  });
  // Fonts and the photo can settle after the first paint; re-place on any size change.
  const ro = (layer as HTMLElement & { _labelsRO?: ResizeObserver })._labelsRO;
  ro?.disconnect();
  if (typeof ResizeObserver !== 'undefined') {
    const next = new ResizeObserver(() => run());
    next.observe(layer);
    (layer as HTMLElement & { _labelsRO?: ResizeObserver })._labelsRO = next;
  }
  void document.fonts?.ready.then(run);
}
