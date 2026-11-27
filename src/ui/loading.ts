// First look: progress dial + five stages, and the goal by voice or text.
// Up to 80% is work that needs no goal (frame, on-device models). With no goal at 80%, it turns orange.
// Once the goal is in, it runs to 100 and moves on; the cloud's first look carries on in the
// background and the talk screen shows it thinking.
import type { GlanceSession } from '../guide/session';
import type { Ctx } from './ctx';
import { $, el, leave } from './dom';
import { icon, type IconName } from './icons';

const STAGES: { label: string; icon: IconName; at: number }[] = [
  { label: 'Frame', icon: 'camera', at: 40 },
  { label: 'Device', icon: 'todevice', at: 80 },
  { label: 'Parts', icon: 'screw', at: 87 },
  { label: 'Steps', icon: 'steps', at: 94 },
  { label: 'Solution', icon: 'flag', at: 100 },
];
const RING = 615.8;

export interface LoadingView {
  el: HTMLElement;
  /** Goal said during capture (may still be arriving). */
  setGoal(text: string, final: boolean): void;
  destroy(): void;
}

export function showLoading(ctx: Ctx, session: GlanceSession, onReady: () => void): LoadingView {
  const ticks = Array.from({ length: 60 }, (_, k) => {
    const a = -Math.PI / 2 + (k * 2 * Math.PI) / 60;
    const r2 = k % 5 ? 118 : 112;
    return `<line x1="${150 + 128 * Math.cos(a)}" y1="${150 + 128 * Math.sin(a)}" x2="${150 + r2 * Math.cos(a)}" y2="${150 + r2 * Math.sin(a)}" stroke="#2B2E33" stroke-width="${k % 5 ? 2 : 3}" stroke-linecap="round"></line>`;
  }).join('');
  const dots = Array.from({ length: ctx.maxLooks }, () => '<span></span>').join('');
  const stages = STAGES.map((s) => `
    <div class="stage"><div class="stage-node"><span class="c">${icon(s.icon, 20, 2.2)}</span><span class="l">${s.label}</span></div><span class="stage-line"></span></div>`).join('');

  const view = el(`
<section class="screen enter" aria-label="First look">
  <div class="bg"></div>
  <div class="looks"><span class="glass pill" role="img" aria-label="Cloud looks used">${icon('cloud', 18, 2.2)}<span class="dots">${dots}</span></span></div>
  <div class="load-mid">
    <div class="dial">
      <svg width="300" height="300" viewBox="0 0 300 300" aria-hidden="true">${ticks}
        <circle cx="150" cy="150" r="98" fill="none" stroke="#1A1C1F" stroke-width="14"></circle>
        <circle class="ring" cx="150" cy="150" r="98" fill="none" stroke="#FFD21F" stroke-width="14" stroke-linecap="round" stroke-dasharray="${RING}" stroke-dashoffset="${RING}" transform="rotate(-90 150 150)"></circle>
      </svg>
      <svg class="spin" width="300" height="300" viewBox="0 0 300 300" aria-hidden="true"><circle cx="150" cy="150" r="80" fill="none" stroke="rgba(255,210,31,0.35)" stroke-width="2" stroke-dasharray="4 10"></circle></svg>
      <div class="pct cond" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0"><span data-el="pct">0</span><small>%</small></div>
    </div>
    <div class="stages">${stages}</div>
  </div>
  <label class="goal-bar">
    <span class="sr-only">What are we fixing?</span>
    <input type="text" placeholder="What are we fixing?" enterkeyhint="send" autocomplete="off">
    <span class="mic-wrap"><span class="halo hidden"></span><button class="mic-btn" type="button" aria-label="Hold to say the goal">${icon('mic', 24, 2.2)}</button></span>
  </label>
</section>`);

  const ring = $<SVGCircleElement>(view, '.ring');
  const pctEl = $(view, '[data-el=pct]');
  const pctBox = $(view, '.pct');
  const stageEls = [...view.querySelectorAll<HTMLElement>('.stage')];
  const bar = $(view, '.goal-bar');
  const input = $<HTMLInputElement>(view, 'input');
  const micBtn = $<HTMLButtonElement>(view, '.mic-btn');
  const halo = $(view, '.halo');
  const micIcon = micBtn.innerHTML;

  let pct = 0;
  let frameDone = true;
  let deviceDone = false;
  let lookStarted = false;
  let goal = '';
  let goalSent = false;
  let listening = false;

  const looksUsed = () => session.state.looks;
  const paintDots = () => view.querySelectorAll('.dots span').forEach((d, i) => d.classList.toggle('on', i < looksUsed()));

  ctx.prepareDevice().finally(() => { deviceDone = true; maybeStart(); });

  function target(): number {
    if (goalSent) return 100;
    let t = frameDone ? 40 : 0;
    t = deviceDone ? 80 : t + 39 * Math.min(1, (Date.now() - t0) / 8000);
    return Math.min(80, t);
  }
  const t0 = Date.now();

  const tick = window.setInterval(() => {
    const t = target();
    pct = pct < t ? Math.min(t, pct + Math.max(0.6, (t - pct) * 0.18)) : pct;
    const shown = Math.floor(pct);
    pctEl.textContent = String(shown);
    pctBox.setAttribute('aria-valuenow', String(shown));
    ring.style.strokeDashoffset = (RING * (1 - pct / 100)).toFixed(1);
    stageEls.forEach((s, i) => {
      const at = STAGES[i].at;
      const prev = i ? STAGES[i - 1].at : 0;
      s.classList.toggle('done', pct >= at);
      s.classList.toggle('now', pct < at && pct >= prev);
    });
    const waiting = pct >= 80 && !goalSent && !goal.trim() && !listening;
    bar.classList.toggle('lit', waiting);
    bar.classList.toggle('nudge', waiting);
    halo.classList.toggle('hidden', !waiting);
    ring.style.stroke = waiting ? '#FF7A1A' : '#FFD21F';
    pctBox.style.color = waiting ? '#FF7A1A' : '';
    paintDots();
    if (goalSent && pct >= 100) {
      window.clearInterval(tick);
      window.setTimeout(onReady, 450);
    }
  }, 100);

  function send() {
    const g = input.value.trim();
    if (!g || goalSent) return;
    goal = g;
    goalSent = true;
    input.blur();
    bar.classList.add('sent');
    bar.classList.remove('listening');
    micBtn.innerHTML = icon('check', 24, 3);
    maybeStart();
  }

  function maybeStart() {
    if (!goalSent || !deviceDone || lookStarted) return;
    lookStarted = true;
    // Runs on after this screen has gone; a failure is spoken and shown on the talk screen.
    session.start(goal).catch((e) => console.warn('Glance:', e));
  }

  input.addEventListener('input', () => { goal = input.value; if (goalSent) { goalSent = false; bar.classList.remove('sent'); micBtn.innerHTML = micIcon; } });
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); send(); } });

  // Hold the mic to speak the goal; the words are typed into the box as they are recognised.
  let heard = '';
  let releaseTimer = 0;
  const micDown = (e: Event) => {
    e.preventDefault();
    if (listening || !ctx.listener.supported) return;
    ctx.initNano();
    listening = true;
    heard = '';
    window.clearTimeout(releaseTimer);
    bar.classList.add('listening');
    bar.classList.remove('sent');
    goalSent = false;
    micBtn.innerHTML = micIcon;
    ctx.listener.start({
      onInterim: (t) => { input.value = `${heard} ${t}`.trim(); goal = input.value; },
      onFinal: (t) => { heard = `${heard} ${t}`.trim(); input.value = heard; goal = heard; if (!listening) send(); },
    });
  };
  const micUp = () => {
    if (!listening) return;
    listening = false;
    bar.classList.remove('listening');
    ctx.listener.stop();
    // The final words can arrive just after release; send what we have if they don't.
    releaseTimer = window.setTimeout(send, 900);
  };
  micBtn.addEventListener('pointerdown', (e) => { micBtn.setPointerCapture(e.pointerId); micDown(e); });
  micBtn.addEventListener('pointerup', micUp);
  micBtn.addEventListener('pointercancel', micUp);
  micBtn.addEventListener('keydown', (e) => { if ((e.key === ' ' || e.key === 'Enter') && !e.repeat) micDown(e); });
  micBtn.addEventListener('keyup', (e) => { if (e.key === ' ' || e.key === 'Enter') micUp(); });
  if (!ctx.listener.supported) micBtn.disabled = true;

  function destroy() {
    window.clearInterval(tick);
    window.clearTimeout(releaseTimer);
    if (listening) ctx.listener.stop();
    leave(view);
  }

  ctx.root.append(view);
  return {
    el: view,
    setGoal(text: string, final: boolean) {
      if (goalSent) return;
      input.value = text;
      goal = text;
      if (final && text.trim()) send();
    },
    destroy,
  };
}
