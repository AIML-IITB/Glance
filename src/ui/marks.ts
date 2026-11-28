// A photo with boxes drawn on it (loading screen: found parts; talk screen: what the cloud's answer is about).
// The photo is shown whole (never cropped), so boxes in 0..1000 line up with it.
import type { Focus, Frame } from '../types';
import { esc, frameUrl } from './dom';

/** Boxes for the marks layer. Labels near the right edge line up with the box's right side to stay on the photo. */
export function marksHtml(marks: Focus[]): string {
  return marks.map((p, i) => {
    const [y0, x0, y1, x1] = p.box;
    return `<div class="mark fadein${x1 > 750 ? ' right' : ''}" title="${esc(p.label)}" style="top:${y0 / 10}%;left:${x0 / 10}%;height:${(y1 - y0) / 10}%;width:${(x1 - x0) / 10}%;animation-delay:${i * 60}ms">
      <span class="mark-label">${esc(p.label)}</span></div>`;
  }).join('');
}

/** The photo at its own aspect ratio with a marks layer (data-el="marks") and optional extra overlay. */
export function shotHtml(frame: Frame, alt: string, marks: Focus[] = [], extra = ''): string {
  return `<div class="shot" style="--r:${(frame.width / frame.height).toFixed(4)};aspect-ratio:${frame.width} / ${frame.height}">
    <img alt="${esc(alt)}" src="${frameUrl(frame.base64)}">
    <div class="marks" data-el="marks">${marksHtml(marks)}</div>${extra}</div>`;
}
