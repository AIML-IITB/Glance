// First look: the photo with its parts boxed, a five-stage progress bar, and the goal by voice or text.
// Up to 80% is work that needs no goal (frame, on-device models). With no goal at 80%, the prompt lights up.
// Once the goal is in, it runs to 100 and moves on; the cloud's first look carries on in the
// background and the talk screen shows it thinking.
import type { GlanceSession } from '../guide/session';
import type { Focus, Frame } from '../types';
import type { Ctx } from './ctx';
import { $, el, leave } from './dom';
import { marksHtml, shotHtml } from './marks';
import { declutter } from './labels';
import { rememberMarks } from './local-focus';
import { icon, type IconName } from './icons';

const STAGES: { label: string; icon: IconName; at: number }[] = [
  { label: 'Frame', icon: 'camera', at: 40 },
  { label: 'Device', icon: 'todevice', at: 80 },
  { label: 'Parts', icon: 'part', at: 87 },
  { label: 'Steps', icon: 'steps', at: 94 },
  { label: 'Solution', icon: 'flag', at: 100 },
];

export interface LoadingView {
  el: HTMLElement;
  /** Goal said during capture (may still be arriving). */
  setGoal(text: string, final: boolean): void;
  destroy(): void;
}

export function showLoading(ctx: Ctx, session: GlanceSession, frame: Frame, onReady: () => void): LoadingView {
  const dots = Array.from({ length: ctx.maxLooks }, () => '<span></span>').join('');
  const stages = STAGES.map((s) => `
    <div class="stage"><div class="stage-node"><span class="c">${icon(s.icon, 20, 2.2)}</span><span class="l">${s.label}</span></div><span class="stage-line"></span></div>`).join('');

  const view = el(`
<section class="screen enter load" aria-label="First look">
  <div class="bg"></div>
  <div class="looks"><span class="pill" role="img" aria-label="Cloud looks used">${icon('cloud', 18, 2.2)}<span class="dots">${dots}</span></span></div>
  <div class="load-col">
    <div class="shot-area">
      ${shotHtml(frame, 'Your photo', [], `<span class="finding" data-el="finding"><span class="spinfast">${icon('think', 16, 2.2)}</span><span class="shimmer">Finding parts</span></span>`)}
    </div>
    <div class="load-head"><span class="label">First look</span><h2>What are we fixing?</h2><p>Glance is marking the parts it can see. Say or type the job, and it plans the steps.</p></div>
    <div class="stages" role="progressbar" aria-label="Progress" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0">${stages}</div>
    <label class="goal-bar">
      <span class="sr-only">What are we fixing?</span>
      <input type="text" placeholder="Say or type the job" enterkeyhint="send" autocomplete="off">
      <button class="mic-toggle" type="button" aria-pressed="false" aria-label="Microphone off. Tap to say the goal.">${icon('mic', 22)}</button>
    </label>
  </div>
</section>`);

  const stagesEl = $(view, '.stages');
  const stageEls = [...view.querySelectorAll<HTMLElement>('.stage')];
  const bar = $(view, '.goal-bar');
  const input = $<HTMLInputElement>(view, 'input');
  const micBtn = $<HTMLButtonElement>(view, '.mic-toggle');
  const marks = $(view, '[data-el=marks]');
  const finding = $(view, '[data-el=finding]');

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

  // Box the parts while the user says what the job is.
  ctx.findParts(frame).then(drawParts).catch((e) => {
    console.warn('Glance: finding parts failed', e);
    finding.classList.add('hidden');
  });
  function drawParts(parts: Focus[]) {
    finding.classList.add('hidden');
    marks.innerHTML = marksHtml(parts);
    declutter(marks);
    // Keep them: the talk screen highlights a part from these after an on-device answer.
    ctx.photoMarks = rememberMarks(null, frame, parts);
  }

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
    stagesEl.setAttribute('aria-valuenow', String(Math.floor(pct)));
    stageEls.forEach((s, i) => {
      const at = STAGES[i].at;
      const prev = i ? STAGES[i - 1].at : 0;
      s.classList.toggle('done', pct >= at);
      s.classList.toggle('now', pct < at && pct >= prev);
    });
    const waiting = pct >= 80 && !goalSent && !goal.trim() && !listening;
    bar.classList.toggle('lit', waiting);
    bar.classList.toggle('nudge', waiting);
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
    maybeStart();
  }

  function maybeStart() {
    if (!goalSent || !deviceDone || lookStarted) return;
    lookStarted = true;
    // Runs on after this screen has gone; a failure is spoken and shown on the talk screen.
    session.start(goal).catch((e) => console.warn('Glance:', e));
  }

  input.addEventListener('input', () => { goal = input.value; if (goalSent) { goalSent = false; bar.classList.remove('sent'); } });
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); send(); } });

  // Tap the mic to start speaking the goal, tap again to stop and send it.
  // The words are typed into the box as they are recognised.
  let heard = '';
  let stopTimer = 0;
  function setMic(on: boolean) {
    listening = on;
    micBtn.classList.toggle('on', on);
    micBtn.setAttribute('aria-pressed', String(on));
    micBtn.setAttribute('aria-label', on ? 'Microphone on. Tap to stop and send.' : 'Microphone off. Tap to say the goal.');
    bar.classList.toggle('listening', on);
  }
  function micOn() {
    ctx.initNano();
    heard = '';
    window.clearTimeout(stopTimer);
    bar.classList.remove('sent');
    goalSent = false;
    setMic(true);
    ctx.listener.start({
      onInterim: (t) => { input.value = `${heard} ${t}`.trim(); goal = input.value; },
      onFinal: (t) => { heard = `${heard} ${t}`.trim(); input.value = heard; goal = heard; if (!listening) send(); },
    });
  }
  function micOff() {
    setMic(false);
    ctx.listener.stop();
    // The final words can arrive just after the tap; send what we have if they don't.
    stopTimer = window.setTimeout(send, 900);
  }
  micBtn.addEventListener('click', (e) => {
    e.preventDefault();
    if (listening) micOff(); else micOn();
  });
  if (!ctx.listener.supported) micBtn.disabled = true;

  function destroy() {
    window.clearInterval(tick);
    window.clearTimeout(stopTimer);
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
