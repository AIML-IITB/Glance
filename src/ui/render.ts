// Pure DOM rendering for Glance. Everything is built with textContent (model output is never parsed as HTML).
import type { SceneMap, Session, Turn } from '../types';
import { PRICE_SOURCE, type Summary } from './meter';
import type { LastPhoto } from '../guide/session';
import { tokenize } from '../rag/bm25';

type Attrs = Record<string, string | boolean | undefined>;

export function h(tag: string, attrs: Attrs = {}, ...kids: (Node | string | null | undefined | false)[]): HTMLElement {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === false) continue;
    if (k === 'class') el.className = String(v);
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const k of kids) if (k !== null && k !== undefined && k !== false) el.append(k);
  return el;
}

export interface Chip {
  label: string;
  tone?: 'ok' | 'cloud' | 'bad';
  title?: string;
}

export function renderChips(root: HTMLElement, chips: Chip[]) {
  root.replaceChildren(...chips.map((c) => h('span', { class: `chip ${c.tone ?? ''}`, title: c.title }, c.label)));
}

const SOURCE_LABEL: Record<Turn['source'], string> = { on_device: 'on device', in_cloud: 'cloud', rules: 'instant, no model' };
/** Why a photo was taken. Every photo after the first is taken only when the user says so. */
const REASON_LABEL: Record<string, string> = {
  start: 'first look',
  model_asked: 'photo: Glance asked',
  user_asked: 'photo: you asked',
  step_done: 'photo: step check',
  low_score: 'photo: not in my notes',
  manual: 'photo: you took it',
};

const secs = (ms: number) => `${(ms / 1000).toFixed(1)} s`;

function turnNodes(t: Turn): HTMLElement[] {
  const out: HTMLElement[] = [];
  if (t.heard && !t.heard.startsWith('(')) out.push(h('div', { class: 'msg user' }, t.heard));
  const meta = h('div', { class: 'meta' },
    h('span', { class: `badge ${t.source}`, title: 'Where the reply was generated' }, SOURCE_LABEL[t.source]),
    t.look ? h('span', { class: `badge ${t.look.ok ? 'look' : 'fail'}` },
      `${REASON_LABEL[t.look.reason] ?? 'looked'}${t.look.ok ? '' : ' (failed)'}`) : null,
    t.ms ? h('span', { class: 'badge time' }, secs(t.ms)) : null,
  );
  out.push(h('div', { class: 'msg glance' }, t.said || '…', meta));
  return out;
}

export function renderTranscript(root: HTMLElement, turns: Turn[], pending: string | null) {
  if (!turns.length && !pending) return;
  const nodes = turns.flatMap(turnNodes);
  if (pending) nodes.push(h('div', { class: 'msg glance pending' }, pending));
  const nearBottom = root.scrollHeight - root.scrollTop - root.clientHeight < 80;
  root.replaceChildren(...nodes);
  if (nearBottom || pending) root.scrollTop = root.scrollHeight;
}

export function renderSteps(root: HTMLElement, scene: SceneMap | null, current: number) {
  if (!scene) return;
  if (!scene.steps.length) {
    root.replaceChildren(h('li', { class: 'placeholder' }, 'No steps yet. Ask Glance what to do, or press Look now.'));
    return;
  }
  root.replaceChildren(...[...scene.steps].sort((a, b) => a.n - b.n).map((s) => {
    const cls = s.n < current ? 'done' : s.n === current ? 'current' : '';
    return h('li', { class: cls, 'aria-current': s.n === current ? 'step' : undefined },
      h('span', { class: 'n' }, String(s.n)),
      h('span', {}, s.instruction),
      s.warning ? h('span', { class: 'warn' }, `⚠ ${s.warning}`) : null,
      s.doneWhen ? h('span', { class: 'when' }, `Done when: ${s.doneWhen}`) : null,
    );
  }));
  root.querySelector('li.current')?.scrollIntoView({ block: 'nearest' });
}

export function renderScene(root: HTMLElement, scene: SceneMap | null) {
  if (!scene) return;
  const list = (title: string, items: string[], cls = '') =>
    items.length ? [h('h3', {}, title), h('ul', { class: cls }, ...items.map((i) => h('li', {}, i)))] : [];
  const partName = (id?: string) => scene.parts.find((p) => p.id === id)?.name;
  root.replaceChildren(
    h('p', {}, h('b', {}, 'Device: '), scene.device),
    h('p', { class: 'tag' }, `Scene version ${scene.version}`),
    ...list('Parts', scene.parts.map((p) => `${p.name}: ${p.where}`)),
    ...list('Fasteners', scene.fasteners.map((f) =>
      `${f.count} × ${f.type}${f.size ? ` (${f.size})` : ''}, ${f.where}${partName(f.partId) ? `, holds ${partName(f.partId)}` : ''}`)),
    ...list('Hazards', scene.hazards),
    ...list('Not sure about', scene.unsure, 'unsure'),
  );
}

export function renderCounters(root: HTMLElement, s: Session, maxLooks: number) {
  const onDevice = s.turns.filter((t) => t.source === 'on_device').length;
  // Look turns are counted as cloud looks, not as cloud guide replies.
  const cloudTurns = s.turns.filter((t) => t.source === 'in_cloud' && !t.look).length;
  const box = (cls: string, n: string, label: string, title: string) =>
    h('div', { class: `counter ${cls}`, title }, h('b', {}, n), h('span', {}, label));
  root.replaceChildren(
    box('cloud', `${s.looks}/${maxLooks}`, 'cloud looks', 'Frames sent to the cloud model (first look included)'),
    box('device', String(onDevice), 'on-device turns', 'Replies generated by Gemini Nano on this computer'),
    box('', String(cloudTurns), 'cloud turns', 'Replies that fell back to the cloud because Nano was unavailable'),
  );
}

// ---------- hybrid savings ----------
const n0 = (x: number) => Math.round(x).toLocaleString('en-US');
export const fmtUsd = (x: number) => (Math.abs(x) >= 1 ? `$${x.toFixed(2)}` : Math.abs(x) >= 0.01 ? `$${x.toFixed(3)}` : `$${x.toFixed(4)}`);
export const fmtBytes = (b: number) => (b >= 1e6 ? `${(b / 1e6).toFixed(1)} MB` : `${Math.max(0, Math.round(b / 1e3))} KB`);
export const fmtSecs = (ms: number) => (ms >= 60_000 ? `${Math.floor(ms / 60_000)} min ${Math.round((ms % 60_000) / 1000)} s` : `${Math.round(ms / 1000)} s`);

export function renderSavings(root: HTMLElement, s: Summary) {
  if (!s.actual.calls && !s.localTurns) {
    root.replaceChildren(h('h2', {}, 'Hybrid savings'), h('p', { class: 'tag' }, 'Numbers appear once you start talking to Glance.'));
    return;
  }
  const big = (value: string, label: string, title: string) =>
    h('div', { class: 'big', title }, h('b', {}, value), h('span', {}, label));
  const row = (label: string, a: string, b: string) => h('tr', {}, h('th', {}, label), h('td', {}, a), h('td', {}, b));
  const per = s.measured ? "measured from this session's looks" : 'estimated until the first look is measured';
  root.replaceChildren(
    h('h2', {}, 'Hybrid savings, this session'),
    h('div', { class: 'bigs' },
      big(`${Math.max(0, Math.round(s.saved.tokensPct))}%`, 'fewer cloud tokens', `${n0(s.saved.tokens)} tokens not sent to the cloud`),
      big(n0(s.saved.photos), 'photos kept on this device', 'A cloud-only assistant sends a photo with every reply'),
      big(fmtSecs(s.saved.ms), 'less waiting', 'Cloud-only wait minus the real cloud and on-device time'),
      big(fmtUsd(s.saved.usdPer1000), 'saved per 1,000 repairs like this', `Saved this session: ${fmtUsd(s.saved.usd)}`),
    ),
    h('table', { class: 'cmp' },
      h('thead', {}, h('tr', {}, h('th', {}, ''), h('th', {}, 'Glance'), h('th', {}, 'Cloud-only'))),
      h('tbody', {},
        row('Replies on this device', `${n0(s.localTurns)} (${n0(s.nanoTurns)} Nano, ${n0(s.rulesTurns)} instant)`, '0'),
        row('Cloud calls', n0(s.actual.calls), n0(s.cloudOnly.calls)),
        row('Cloud tokens', n0(s.actual.inTok + s.actual.outTok), n0(s.cloudOnly.inTok + s.cloudOnly.outTok)),
        row('Cost', fmtUsd(s.actual.usd), fmtUsd(s.cloudOnly.usd)),
        row('Uploaded', fmtBytes(s.actual.bytesUp), fmtBytes(s.cloudOnly.bytesUp)),
        row('Waiting on the cloud', fmtSecs(s.actual.ms), fmtSecs(s.cloudOnly.ms)),
      ),
    ),
    h('p', { class: 'foot' },
      `Cloud-only means every reply sends a photo and the question to ${s.price.label}, ${per}. ` +
      `Prices: $${s.price.input.toFixed(2)} input and $${s.price.output.toFixed(2)} output per 1M tokens (${PRICE_SOURCE}). ` +
      'Cloud tokens are counted by the API; on-device tokens are estimated at 4 characters per token.'),
  );
}

// ---------- last photo with boxes ----------
const REASON_SHORT: Record<string, string> = {
  start: 'first look', model_asked: 'Glance asked', user_asked: 'you asked', step_done: 'step check', low_score: 'not in my notes', manual: 'you took it',
};

/** Generic words that name no particular part, so they can't pick a box on their own. */
const VAGUE = new Set(['part', 'thing', 'one', 'piece', 'phone', 'laptop', 'device', 'side', 'top', 'bottom', 'left', 'right', 'screw', 'cable']);

/**
 * Which marks to highlight.
 * - Right after a look: the cloud's focus.
 * - After a local reply: the mark whose label shares the most words with the question ("where is the charging port?"
 *   lights up "USB-C charging port"). Generic words alone ("screw", "phone") need a second word to count.
 * - Otherwise: Nano's top note, but only if that top note is itself a part or fastener on this photo.
 */
export function focusIds(photo: LastPhoto | null, turns: Turn[], step?: { partIds: string[]; fastenerIds: string[] } | null): string[] {
  if (!photo) return [];
  const last = turns.at(-1);
  if (!last || (last.look && last.look.ok)) return photo.focus;
  const named = (text: string): string[] => {
    const q = new Set(tokenize(text));
    let best: string | null = null;
    let bestScore = 0;
    let bestFit = 0;
    let tie = false;
    for (const m of photo.marks) {
      const words = new Set(tokenize(m.label));
      const shared = [...words].filter((w) => q.has(w));
      const score = shared.filter((w) => !VAGUE.has(w)).length * 2 + shared.filter((w) => VAGUE.has(w)).length;
      // Same score: the label with fewer extra words fits better ("safety pin" -> "Safety Pin and Seal",
      // not "Valve Wheel and Safety Pin").
      const fit = words.size ? shared.length / words.size : 0;
      if (score > bestScore || (score === bestScore && score > 0 && fit > bestFit)) { best = m.id; bestScore = score; bestFit = fit; tie = false; }
      else if (score === bestScore && score > 0 && fit === bestFit) tie = true;
    }
    return best && bestScore >= 2 && !tie ? [best] : [];
  };
  // 1. the part the user named
  const asked = named(last.heard);
  if (asked.length) return asked;
  // 2. the part Glance just told them to touch ("pull the safety pin")
  const told = named(last.said);
  if (told.length) return told;
  // 3. the parts of the step they are on
  const onPhoto = new Set(photo.marks.map((m) => m.id));
  const stepIds = step ? [...step.partIds, ...step.fastenerIds].filter((id) => onPhoto.has(id)) : [];
  if (stepIds.length) return stepIds.slice(0, 3);
  // 4. Nano's top note, if it is a part on this photo
  const top = last.chunkIds[0]?.match(/^(?:part|fastener):(.+)$/)?.[1];
  return top && onPhoto.has(top) ? [top] : [];
}

let shownAt = 0;
export function renderPhoto(
  els: { row: HTMLElement; fig: HTMLElement; img: HTMLImageElement; marks: HTMLElement; cap: HTMLElement },
  photo: LastPhoto | null,
  focus: string[],
) {
  els.fig.hidden = !photo;
  els.row.classList.toggle('two', !!photo);
  if (!photo) { shownAt = 0; return; }
  if (photo.at !== shownAt) {
    els.img.src = `data:${photo.frame.mimeType};base64,${photo.frame.base64}`;
    shownAt = photo.at;
  }
  const on = new Set(focus);
  els.marks.replaceChildren(...photo.marks.map((m) => {
    const [y0, x0, y1, x1] = m.box;
    const d = h('div', {
      class: `mark ${m.kind}${on.has(m.id) ? ' focus' : ''}${y0 < 60 ? ' low' : ''}`,
      title: m.label,
    }, on.has(m.id) || !on.size ? h('span', {}, m.label) : null);
    d.style.cssText = `top:${y0 / 10}%;left:${x0 / 10}%;height:${(y1 - y0) / 10}%;width:${(x1 - x0) / 10}%`;
    return d;
  }));
  const named = photo.marks.filter((m) => on.has(m.id)).map((m) => m.label);
  const time = new Date(photo.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  els.cap.replaceChildren(
    `Last photo sent to the cloud · ${REASON_SHORT[photo.reason] ?? 'photo'} · ${time}`,
    photo.locating ? ' · marking parts…' : named.length ? ' · showing ' : photo.marks.length ? '' : ' · no boxes returned',
    named.length ? h('b', {}, named.join(', ')) : '',
  );
}
