// Tiny DOM helpers. Screens build their markup once and then patch it, so CSS animations keep running.

export function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
}

/** Parses one root element from markup. */
export function el<T extends HTMLElement = HTMLElement>(html: string): T {
  const t = document.createElement('template');
  t.innerHTML = html.trim();
  const node = t.content.firstElementChild;
  if (!node) throw new Error('el(): markup has no element');
  return node as T;
}

/** querySelector that throws when the element is missing (a markup bug, not a runtime condition). */
export function $<T extends Element = HTMLElement>(root: ParentNode, sel: string): T {
  const node = root.querySelector(sel);
  if (!node) throw new Error(`Missing element: ${sel}`);
  return node as T;
}

export function frameUrl(base64: string): string {
  return `data:image/jpeg;base64,${base64}`;
}

/** Fades a screen out, then removes it. */
export function leave(view: HTMLElement) {
  if (!view.isConnected) return;
  view.classList.remove('enter');
  view.classList.add('leave');
  window.setTimeout(() => view.remove(), 300);
}
