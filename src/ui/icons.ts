// Glance icon family. Drawn for this app on a 24-unit grid with a 3-unit margin (live area 3..21).
// Rules: one stroke weight (scaled with size so every icon reads the same), square caps and mitred joins (a
// drafting-pen line that suits the "workshop manual" look), geometry from straight runs, 45° angles and plain
// arcs, outline by default. Familiar silhouettes for familiar actions (mic, camera, back, close); clearer
// metaphors elsewhere ("on device" is a handset, not a circuit chip; "testing" is power on; the spinner is an arc).
export const ICONS = {
  // step kinds
  action: '<path d="M13.5 3.5l7 7-3 3-7-7z"/><path d="M10 10l-6.5 6.5 4 4L14 14"/>',            // screwdriver: do something
  location: '<circle cx="12" cy="12" r="6.5"/><path d="M12 2.5v4M12 17.5v4M2.5 12h4M17.5 12h4"/>', // crosshair: find it
  inspect: '<circle cx="10.5" cy="10.5" r="6"/><path d="M15 15l5.5 5.5"/>',                         // loupe: check it
  test: '<path d="M12 3v8"/><path d="M7.2 6.2a7.5 7.5 0 1 0 9.6 0"/>',                            // power: try it

  // navigation and actions
  back: '<path d="M19.5 12h-15M10.5 6l-6 6 6 6"/>',
  next: '<path d="M4.5 12h15M13.5 6l6 6-6 6"/>',
  prev: '<path d="M14.5 6l-6 6 6 6"/>',
  stepback: '<path d="M12.5 6l-6 6 6 6M19 6l-6 6 6 6"/>',
  jump: '<path d="M4 12h12M11 7l5 5-5 5M20 5v14"/>',
  send: '<path d="M5 12h14M13 6l6 6-6 6"/>',
  check: '<path d="M4.5 12.5l4.5 4.5L19.5 6.5"/>',
  close: '<path d="M6 6l12 12M18 6L6 18"/>',
  exit: '<path d="M10 4H4v16h6"/><path d="M15 8l4 4-4 4M19 12H9"/>',
  expand: '<path d="M4 10V4h6M20 14v6h-6M4 4l6.5 6.5M20 20l-6.5-6.5"/>',
  log: '<path d="M4 6h16M4 12h16M4 18h10"/>',
  steps: '<path d="M9 6h11M9 12h11M9 18h11M4 6h1.5M4 12h1.5M4 18h1.5"/>',
  flag: '<path d="M5 21V4h12l-2.5 4.5L17 13H5"/>',
  grid: '<path d="M4 4h16v16H4zM4 12h16M12 4v16"/>',

  // capture
  camera: '<path d="M3 7.5h4.5L9 5h6l1.5 2.5H21V19H3z"/><circle cx="12" cy="13" r="3.5"/>',
  gallery: '<path d="M3 5h18v14H3z"/><path d="M3 15.5l5-5 4.5 4.5 3-3 5.5 5.5"/><path d="M15 8.5h1.5"/>',
  flash: '<path d="M13.5 3L6 13h5.5l-1 8 7.5-10.5H12.5z"/>',
  video: '<path d="M3 6.5h12.5v11H3z"/><path d="M15.5 10.5L21 7v10l-5.5-3.5"/>',
  tap: '<path d="M12 9.5v.01"/><circle cx="12" cy="12" r="3"/><path d="M12 3v2.5M12 18.5V21M3 12h2.5M18.5 12H21"/>',

  // voice and audio
  mic: '<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21M8.5 21h7"/>',
  ear: '<path d="M7.5 9.5a4.5 4.5 0 1 1 9 0c0 3.5-3.5 4-3.5 7a2.75 2.75 0 0 1-5.5 0"/><path d="M10.5 9.5a1.5 1.5 0 0 1 3 0"/>',
  speaker: '<path d="M4 9h4l5-4v14l-5-4H4z"/><path d="M16.5 9.5a3.5 3.5 0 0 1 0 5M19 7a7 7 0 0 1 0 10"/>',
  keyboard: '<path d="M3 6.5h18v11H3z"/><path d="M6.5 10h1M10 10h1M13.5 10h1M17 10h.5M7 14h10"/>',
  play: '<path d="M7 5l12 7-12 7z"/>',
  replay: '<path d="M4.5 12A7.5 7.5 0 1 0 6.7 6.7"/><path d="M4.5 4v4.5H9"/>',

  // where answers come from
  cloud: '<path d="M7 18.5h10.5a3.75 3.75 0 0 0 .4-7.48A6 6 0 0 0 6.3 10.2 4.15 4.15 0 0 0 7 18.5z"/>',
  askcloud: '<path d="M7 18.5h10.5a3.75 3.75 0 0 0 .4-7.48A6 6 0 0 0 6.3 10.2 4.15 4.15 0 0 0 7 18.5z"/><path d="M10.5 11.5a1.75 1.75 0 1 1 2.4 1.6c-.6.25-.9.6-.9 1.2M12 16v.01"/>',
  chip: '<path d="M7 3h10v18H7z"/><path d="M10.5 17.5h3"/>',      // on this device (a handset)
  todevice: '<path d="M7 3h10v18H7z"/><path d="M10.5 17.5h3"/>',
  user: '<circle cx="12" cy="8" r="4"/><path d="M4 21c.9-4.4 4-7 8-7s7.1 2.6 8 7"/>',

  // parts and safety
  part: '<path d="M4 8l8-4 8 4v8l-8 4-8-4z"/><path d="M4 8l8 4 8-4M12 12v8"/>',
  screw: '<circle cx="12" cy="12" r="8"/><path d="M12 8v8M8 12h8"/>',                              // Phillips head
  hazard: '<path d="M12 3.5l9 16H3z"/><path d="M12 10v4.5M12 17v.01"/>',
  hold: '<path d="M8 12V5.5a1.5 1.5 0 0 1 3 0V11M11 10.5V4.5a1.5 1.5 0 0 1 3 0V11M14 11V6.5a1.5 1.5 0 0 1 3 0V14a7 7 0 0 1-7 7c-2.4 0-4-1-5.2-3L3 14.8a1.5 1.5 0 0 1 2.6-1.5L8 16"/>',
  session: '<path d="M5 3h10l4 4v14H5z"/><path d="M15 3v4h4M8.5 11.5h7M8.5 15h7M8.5 18.5h4"/>',

  // status
  think: '<path d="M20.5 12A8.5 8.5 0 1 1 12 3.5"/>',              // spinner arc (rotated by .spinfast)
} as const;

export type IconName = keyof typeof ICONS;

/** Stroke weight in grid units for a drawn size, so small and large icons look equally heavy. */
function weight(size: number): number {
  if (size <= 16) return 1.9;
  if (size <= 22) return 1.75;
  if (size <= 32) return 1.6;
  return 1.35;
}

/**
 * Inline SVG markup for an icon. Pass label to expose it to screen readers; otherwise it is hidden.
 * `_strokeWidth` is accepted for compatibility with older calls but ignored: the family has one weight.
 */
export function icon(name: IconName, size = 20, _strokeWidth?: number, label?: string): string {
  const a11y = label ? `role="img" aria-label="${label}"` : 'aria-hidden="true"';
  return `<svg class="glyph" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="${weight(size)}" stroke-linecap="square" stroke-linejoin="miter" stroke-miterlimit="8" ${a11y}>${ICONS[name]}</svg>`;
}

/**
 * The Glance mark: viewfinder corner brackets with a square dot on a third, "a quick look at one thing".
 * Works in one colour; the dot takes the signal colour when `accent` is set (app icon, start screen).
 */
export function mark(size = 28, accent = true): string {
  return `<svg class="mark-logo" width="${size}" height="${size}" viewBox="0 0 24 24" aria-hidden="true">
    <path d="M3 8.5V3h5.5M15.5 3H21v5.5M21 15.5V21h-5.5M8.5 21H3v-5.5" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="square"/>
    <rect x="13" y="7.5" width="3.5" height="3.5" fill="${accent ? 'var(--signal)' : 'currentColor'}"/></svg>`;
}

/** One icon per step kind. */
export const KIND_ICON = { action: 'action', location: 'location', inspection: 'inspect', testing: 'test' } as const;

/** Words for the step kinds, as the manual prints them. */
export const KIND_WORD = { action: 'Do', location: 'Find', inspection: 'Inspect', testing: 'Test' } as const;
