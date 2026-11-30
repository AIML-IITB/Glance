// Talking: the phone is set down; Glance talks the user through the steps.
// Voice back-and-forth by default; text via the pull tab; the camera only when needed.
import { PHOTO_SKIPPED } from '../contracts';
import { DONE_HINT, type GlanceSession } from '../guide/session';
import type { Focus, Frame, Step, StepKind, Turn } from '../types';
import { openCamera } from './camera-view';
import { SPEEDS, TINT, type Ctx, type Phase, type Who } from './ctx';
import { $, el, leave, esc } from './dom';
import { icon, KIND_ICON, KIND_WORD } from './icons';
import { shotHtml } from './marks';
import { declutter } from './labels';
import { splitStepReading } from './step-text';
import { openSavings } from './savings';

interface Line { who: Who; text: string; kind?: StepKind; step: number }

export interface TalkView {
  el: HTMLElement;
  /** The session wants a photo (the cloud asked to look). Resolves when the user takes one. */
  requestPhoto(): Promise<Frame>;
  ask(text: string): Promise<void>;
  openCamera(): Promise<void>;
  /** Hide while another screen is on top (stops listening). */
  setHidden(hidden: boolean): void;
  destroy(): void;
}

const speedLabel = (s: number) => `${s}<small>×</small>`;

export function showTalk(ctx: Ctx, session: GlanceSession, onFinish: () => void, onRestart: () => void, opts?: { resuming?: boolean }): TalkView {
  const st = session.state;
  const total = () => st.scene?.steps.length ?? 0;
  const stepOf = (n: number): Step | undefined => st.scene?.steps.find((s) => s.n === n);
  let reached = st.currentStep;

  const view = el(`
<section class="screen enter talk" aria-label="Guide">
  <div class="layer talk-top">
    <button class="gbtn" type="button" data-act="log" aria-label="Log">${icon('log', 20)}</button>
    <button class="step-pill" type="button" data-act="steps" aria-label="Choose a step" aria-expanded="false">
      <span class="n" data-el="stepn"></span><span class="segs" data-el="segs"></span>
      <svg class="chev" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="square" aria-hidden="true"><path d="M6 9l6 6 6-6"></path></svg>
    </button>
    <button class="gbtn speed-btn" type="button" data-act="speed" aria-label="Speech speed">${speedLabel(ctx.speaker.speed)}</button>
    <button class="gbtn" type="button" data-act="exit" aria-label="Exit and start over">${icon('exit', 20)}</button>
  </div>
  <div class="layer cloud-banner hidden" data-el="banner"><span class="fadein">${icon('askcloud', 18, 2.2)}Cloud mode<button type="button" data-act="cloud" aria-label="Leave cloud mode">${icon('close', 13, 2.6)}</button></span></div>
  <div class="layer hero" data-el="hero"></div>
  <div class="layer divider"></div>
  <div class="layer transcript" role="log" aria-label="Conversation for this step" data-el="transcript">
    <div class="transcript-inner">
      <div class="hist" data-el="hist"></div>
      <span class="who" data-el="who"><span class="dot" data-el="whoicon"></span><span data-el="wholabel"></span></span>
      <div data-el="now"></div>
    </div>
  </div>
  <div class="layer voice-status" data-el="status" data-state="idle" role="status" aria-live="polite">
    <span class="vs-pill"><span class="vs-ic" data-el="vsic" aria-hidden="true"></span><span class="vs-text" data-el="vstext"></span>
    <button class="vs-stop hidden" type="button" data-act="skip-voice" aria-label="Stop Glance talking"><i></i>Stop</button></span>
  </div>
  <button class="layer type-tab" type="button" data-act="text" aria-label="Type instead">${icon('keyboard', 14)}Type</button>
  <nav class="layer dock" aria-label="Controls">
    <button class="gbtn" type="button" data-act="back" data-label="Back" aria-label="Back one step">${icon('stepback', 22)}</button>
    <button class="gbtn cloud-btn" type="button" data-act="cloud" data-label="Cloud" aria-pressed="false" aria-label="Cloud mode: ask the cloud model">${icon('askcloud', 22)}</button>
    <button class="mic-toggle" type="button" data-act="mic" aria-pressed="false" aria-label="Microphone off. Tap to talk to Glance.">${icon('mic', 24)}</button>
    <button class="gbtn cam-btn" type="button" data-act="camera" data-label="Photo" aria-label="Open the camera"><span class="halo hidden"></span><span class="halo late hidden"></span>${icon('camera', 22)}</button>
    <button class="gbtn done-btn" type="button" data-act="done" data-label="Done" aria-label="Step done, go to the next step">${icon('check', 22)}</button>
  </nav>
</section>`);

  const $v = <T extends Element = HTMLElement>(s: string) => $<T>(view, s);
  const hero = $v('[data-el=hero]');
  const hist = $v('[data-el=hist]');
  const now = $v('[data-el=now]');
  const whoIcon = $v('[data-el=whoicon]');
  const whoEl = $v('[data-el=who]');
  const whoLabel = $v('[data-el=wholabel]');
  const status = $v('[data-el=status]');
  const statusIc = $v('[data-el=vsic]');
  const statusText = $v('[data-el=vstext]');
  const micBtn = $v<HTMLButtonElement>('[data-act=mic]');
  const camBtn = $v<HTMLButtonElement>('[data-act=camera]');
  const cloudBtn = $v<HTMLButtonElement>('.cloud-btn');
  const backBtn = $v<HTMLButtonElement>('[data-act=back]');
  const pillBtn = $v<HTMLButtonElement>('[data-act=steps]');
  const speedBtn = $v<HTMLButtonElement>('[data-act=speed]');

  // ---------- who is speaking: the tint ----------
  let who: Who = 'device';
  function setWho(w: Who) {
    who = w;
    view.style.setProperty('--tint', TINT[w].color);
    whoIcon.innerHTML = '';
    whoLabel.textContent = TINT[w].label;
    whoEl.dataset.who = w;
  }

  // ---------- step pill + hero ----------
  // The hero always shows the photo above the step card (from Apratim's apratim-ui branch). What is marked on it is
  // decided by the session (session.shown(): a cloud look's highlights, a part picked on this device after an answer,
  // or the current step's parts). "All parts" shows every box; tapping the photo opens it larger.
  let showAll = false;
  // A photo Glance offered after the latest answer, until the user says "Not now" (from Apratim's apratim-ui branch).
  // The latest turn decides, so "done" (filed under the step just finished) still shows its offer on the new step.
  let hintSkipped = 0;
  function hintTurn(): Turn | null {
    const t = [...st.turns].reverse().find((x) => x.look?.reason !== 'start');
    return t?.photoHint && t.at !== hintSkipped ? t : null;
  }
  /** A real offer (the cloud or Nano needs to see something): the camera button pulses. "Done"'s quiet check doesn't. */
  function offerTurn(): Turn | null {
    const t = hintTurn();
    return t && t.photoHint !== DONE_HINT ? t : null;
  }
  /**
   * The photo offer as a compact bar laid over the bottom of the photo (any offer, "done"'s check included), so the
   * step text stays in full view. Never waited on: "Not now", or just talking on, is fine.
   */
  function offerBarHtml(t: Turn): string {
    return `<div class="photo-offer fadein${t.photoHint === DONE_HINT ? ' quiet' : ''}" role="group" aria-label="A photo would help">
      <span class="ic">${icon('camera', 16)}</span><span class="msg" title="Show me ${esc(t.photoHint!)}">Show me <b>${esc(t.photoHint!)}</b></span>
      <button class="primary" type="button" data-act="hint-photo">Take photo</button>
      <button class="close" type="button" data-act="hint-skip" aria-label="Not now">${icon('close', 14)}</button></div>`;
  }
  /** The photo, with what the conversation is about marked, and a caption saying what is marked and who picked it. */
  function photoHtml(): { key: string; html: string } {
    const sh = session.shown();
    if (!sh) return { key: 'none', html: '' };
    const marks = showAll ? sh.all : sh.marks;
    const from = showAll ? 'step' : sh.from;
    const names = marks.map((m) => m.label);
    const what = showAll ? `All marked parts (${sh.all.length})`
      : sh.from === 'cloud' ? (names.length ? `Cloud marked: ${names.join(', ')}` : '')
        : sh.from === 'device' ? `Marked on this device: ${names.join(', ')}`
          : names.length ? `${!st.scene ? 'Parts found' : st.scene.choices?.length && !st.scene.chosenByUser ? 'Which one' : 'This step'}: ${names.join(', ')}`
            : sh.locating ? '' : 'Nothing from this step is marked on the photo';
    const busy = sh.locating ? '<span class="shimmer">Marking parts</span>' : '';
    const offer = asking ? null : hintTurn();
    const key = `${session.lastPhoto?.at}|${from}|${showAll}|${sh.locating}|${offer ? `${offer.at}:${offer.photoHint}` : ''}|${marks.map((m) => `${m.id ?? m.label}:${m.box.join(',')}`).join(';')}`;
    // Cloud highlights are blue pencil; parts picked on this device, and the step's own parts, are marked in ink.
    const cls = from === 'cloud' ? '' : ' local';
    const toggle = sh.all.length > marks.length || showAll
      ? `<button class="photo-toggle label" type="button" data-act="all-marks" aria-pressed="${showAll}">${showAll ? 'Back' : 'All parts'}</button>` : '';
    const html = `<div class="hero-photo fadein"><div class="photo-wrap">
      <button class="shot-area hero-shot${cls}" type="button" data-act="zoom-photo" aria-label="Open the photo larger">${shotHtml(sh.frame, `Your photo${names.length ? `, with ${names.join(', ')} marked` : ''}`, marks)}</button>
      ${offer ? offerBarHtml(offer) : ''}</div>
      <div class="photo-cap"><span class="label">${esc(what)}</span>${busy}${toggle}</div></div>`;
    return { key, html };
  }
  /**
   * The step card, or the card for a photo Glance asked for. An offer sits on the photo; only with no photo yet
   * (a resumed session) does it take the step card's place.
   */
  function stepHtml(n: number, offer: Turn | null): { key: string; html: string } {
    if (offer && !session.shown()) {
      // Same card as a photo request, but Glance carries on: "Not now" (or just talking on) is fine.
      return { key: `offer|${offer.at}|${offer.photoHint}`, html: `<div class="photo-ask glass fadein" role="group" aria-label="Photo request">
        <span class="ic">${icon('camera', 26)}</span>
        <div class="t"><small>A photo would help me check</small><b>${esc(offer.photoHint!)}</b></div>
        <div class="row"><button class="secondary" type="button" data-act="hint-skip">Not now</button>
        <button class="primary" type="button" data-act="hint-photo">${icon('camera', 18)}Take photo</button></div></div>` };
    }
    if (asking) {
      // The cloud wants a photo: say exactly of what. Skipping (or moving to another step) is always allowed.
      const what = st.photoOf ?? 'what you are asking about';
      return { key: `ask|${what}`, html: `<div class="photo-ask glass fadein" role="group" aria-label="Photo request">
        <span class="ic">${icon('camera', 26)}</span>
        <div class="t"><small>Take a photo so I can check</small><b>${esc(what)}</b></div>
        <div class="row"><button class="secondary" type="button" data-act="skip-photo">Skip</button>
        <button class="primary" type="button" data-act="camera">${icon('camera', 18)}Take photo</button></div></div>` };
    }
    const s = stepOf(n);
    if (!s) {
      // The first look is still running: no plan yet.
      return { key: 'pending', html: `<div class="hero-step fadein"><span class="kick label">First look</span><div class="t pending"><span class="shimmer">Planning the steps</span></div></div>` };
    }
    const kind = s.kind ?? 'action';
    return {
      key: `${n}|${s.instruction}|${total()}`,
      html: `<div class="hero-step fadein"><span class="kick label">${icon(KIND_ICON[kind], 16)}<b>${KIND_WORD[kind]}</b> · Step ${String(n).padStart(2, '0')} of ${String(total()).padStart(2, '0')}</span><div class="t">${esc(s.instruction)}</div></div>`,
    };
  }
  /** Repaints one part of the hero only when its content changed (the photo doesn't flicker on every word). */
  function slot(name: string, part: { key: string; html: string }) {
    let box = hero.querySelector<HTMLElement>(`[data-slot=${name}]`);
    if (!box) { box = document.createElement('div'); box.dataset.slot = name; hero.append(box); }
    if (box.dataset.key === part.key) return;
    box.dataset.key = part.key;
    box.innerHTML = part.html;
    box.classList.toggle('hidden', !part.html);
    const layer = box.querySelector<HTMLElement>('[data-el=marks]');
    if (layer) declutter(layer, { preferBelow: true });
  }
  function paintStep() {
    const n = st.currentStep;
    reached = Math.max(reached, n);
    $v('[data-el=stepn]').innerHTML = total() ? `${String(n).padStart(2, '0')}<small>/${String(total()).padStart(2, '0')}</small>` : '';
    $v('[data-el=segs]').innerHTML = Array.from({ length: total() }, (_, k) => `<span class="${k + 1 < n ? 'done' : k + 1 === n ? 'now' : ''}"></span>`).join('');
    backBtn.disabled = n <= 1;
    const offer = asking ? null : offerTurn();
    // The camera button pulses while Glance wants a photo (asked for, or offered).
    const wants = asking || !!offer;
    camBtn.classList.toggle('asking', wants);
    camBtn.classList.toggle('pulse', wants);
    camBtn.querySelectorAll('.halo').forEach((h) => h.classList.toggle('hidden', !wants));
    camBtn.setAttribute('aria-label', wants ? 'Take the photo Glance asked for' : 'Open the camera');
    slot('photo', photoHtml());
    slot('step', stepHtml(n, offer));
  }
  /** The photo, larger, with the same marks. */
  function openPhoto() {
    const sh = session.shown();
    if (!sh) return;
    const marks = showAll ? sh.all : sh.marks;
    const o = openOverlay(`<section class="photo-full fadein" aria-label="Photo"><div class="head"><span class="label">Your photo</span>
      <button class="gbtn" type="button" data-act="close-overlay" aria-label="Close the photo">${icon('close', 20)}</button></div>
      <div class="shot-area hero-shot${sh.from === 'cloud' && !showAll ? '' : ' local'}">${shotHtml(sh.frame, 'Your photo, larger', marks)}</div></section>`);
    const layer = o.querySelector<HTMLElement>('[data-el=marks]');
    if (layer) requestAnimationFrame(() => declutter(layer, { preferBelow: true }));
  }

  // ---------- transcript for the current step ----------
  function linesFor(step: number): Line[] {
    const out: Line[] = [];
    for (const t of st.turns) {
      if ((t.step ?? 1) !== step) continue;
      // "(manual look)", "(resumed)": not something the user said.
      if (t.heard && !t.heard.startsWith('(') && t.look?.reason !== 'start') out.push({ who: 'user', text: t.heard, step });
      // The step card already shows this step: leave a trailing "Step N. <instruction>" out of the transcript.
      const said = t.said ? splitStepReading(t.said, stepOf(step)?.instruction).rest : '';
      if (said) out.push({ who: t.source === 'in_cloud' || t.look?.ok ? 'cloud' : 'device', text: said, kind: t.kind, step });
    }
    return out;
  }

  let speakingText = '';
  let speakingAt = -1;
  let interim = '';
  // What the user just said, waiting for Retry or Confirm.
  let pending = '';
  // The first look may still be running when this screen opens: show it thinking until the intro speaks.
  // (A resumed session takes no photo: nothing to read.)
  let waitingIntro = st.turns.length === 0 && !opts?.resuming;
  let thinking: Phase = waitingIntro ? 'look' : 'idle';

  function rowHtml(l: Line, size: number) {
    const ic = l.who === 'user' ? 'user' : KIND_ICON[l.kind ?? 'action'];
    return `<span class="i" style="color:${TINT[l.who].color}">${icon(ic, size, 2.2)}</span>`;
  }

  function paintTranscript() {
    paintStatus();
    $v('[data-el=who]').classList.remove('hidden');
    if (pending) {
      setWho('user');
      now.innerHTML = `<div class="now-line user"><p>${esc(pending)}</p></div>`;
      return;
    }
    const lines = linesFor(st.currentStep);
    // While Glance reads the step itself, light up the step card instead of repeating the words below it.
    const spoken = speakingText ? splitStepReading(speakingText, stepOf(st.currentStep)?.instruction) : { rest: '', stepAt: -1 };
    hero.querySelector('.hero-step')?.classList.toggle('reading', !!speakingText && spoken.stepAt >= 0 && speakingAt >= spoken.stepAt);
    let current: Line | null;
    if (interim) current = { who: 'user', text: interim, step: st.currentStep };
    else if (speakingText) current = spoken.rest ? { who: ctx.bus.aiWho, text: spoken.rest, step: st.currentStep, kind: lines.at(-1)?.kind } : null;
    else current = lines.at(-1) ?? null;
    const past = lines.filter((l) => !current || l.text !== current.text);
    if (current && !speakingText && !interim && past.length === lines.length) past.pop();
    hist.innerHTML = past.map((l) => `<div class="hist-row">${rowHtml(l, 14)}<span class="x">${esc(l.text)}</span></div>`).join('');

    if (thinking !== 'idle' && !speakingText && !interim) {
      setWho(thinking === 'look' ? 'cloud' : (session.cloudMode ? 'cloud' : 'device'));
      const label = thinking === 'look' ? 'Reading the photo' : 'Searching the guide';
      now.innerHTML = `<div class="thinking fadein"><span class="s spinfast">${icon('think', 22, 2.2)}</span><span class="shimmer">${label}</span></div>`;
      return;
    }
    if (!current) {
      // Nothing to show below the step card (for example Glance is only reading the step): no lone speaker tag,
      // but keep the speaker's colour for the lit step card.
      if (speakingText) setWho(ctx.bus.aiWho);
      $v('[data-el=who]').classList.add('hidden');
      now.innerHTML = '';
      return;
    }
    setWho(current.who);
    const words = current.text.split(/\s+/).filter(Boolean);
    const isUser = current.who === 'user';
    let pos = 0;
    const html = words.map((w) => {
      const start = current!.text.indexOf(w, pos);
      pos = start + w.length;
      const lit = !isUser && (speakingText ? start <= speakingAt : true);
      return `<span class="w${lit ? ' lit' : ''}">${esc(w)} </span>`;
    }).join('');
    now.innerHTML = `<div class="now-line${isUser ? ' user' : ''}">${isUser ? '' : rowHtml(current, 20)}<p>${html}</p></div>`;
  }

  // Pop-up with Retry / Confirm for what the user just said.
  // What was heard is shown in the pop-up itself (on a phone the pop-up would otherwise cover it), so it can be
  // checked before it is sent.
  const confirmPop = el(`<div class="q-pop glass" role="group" aria-label="Send what you said?">
    <p class="q-heard"><span class="label">You said</span><span data-el="qheard"></span></p>
    <div class="q-row"><button class="secondary" type="button" data-act="retry-q">${icon('mic', 18)}Retry</button>
    <button class="primary" type="button" data-act="confirm-q" aria-label="Send to Glance">${icon('check', 18, 3)}Send</button></div></div>`);
  function showConfirm(on: boolean) {
    queueMicrotask(paintStatus);
    if (on) {
      confirmPop.querySelector<HTMLElement>('[data-el=qheard]')!.textContent = pending;
      view.append(confirmPop);
      confirmPop.classList.remove('out');
      return;
    }
    confirmPop.classList.add('out');
    window.setTimeout(() => { if (!pending) confirmPop.remove(); }, 200);
  }

  // ---------- status line: who is doing what, in one place ----------
  // The mic only looks "live" (red, pulsing) while it is really listening. While Glance talks the listener is
  // paused (so it never hears its own voice): the mic shows a quiet red outline, "on, your turn next".
  type VoiceState = 'confirm' | 'speaking' | 'thinking' | 'listening' | 'hearing' | 'idle' | 'novoice';
  let shownState: VoiceState | null = null;
  // A short message that replaces the status for a few seconds (for example the microphone was blocked).
  let note = '';
  let noteTimer = 0;
  function showNote(text: string) {
    note = text;
    window.clearTimeout(noteTimer);
    noteTimer = window.setTimeout(() => { note = ''; paintStatus(); }, 5000);
    paintStatus();
  }
  const miniBars = `<span class="vs-bars">${[6, 12, 18, 10, 14].map((h, k) => `<span style="height:${h}px;animation-delay:${(k * 0.12).toFixed(2)}s"></span>`).join('')}</span>`;
  const STATE_ICON: Record<VoiceState, string> = {
    confirm: icon('user', 16, 2.4),
    speaking: miniBars,
    thinking: `<span class="spinfast">${icon('think', 16, 2.4)}</span>`,
    listening: '<span class="vs-dot"></span>',
    hearing: miniBars,
    idle: icon('mic', 16, 2.4),
    novoice: icon('keyboard', 16, 2.2),
  };
  function paintStatus() {
    let state: VoiceState;
    let text: string;
    if (note && !ctx.speaker.speaking) { state = 'novoice'; text = note; }
    else if (pending) { state = 'confirm'; text = 'Send what you said?'; }
    else if (ctx.speaker.speaking) { state = 'speaking'; text = micMuted ? 'Glance is speaking' : 'Glance is speaking, then your turn'; }
    else if (thinking !== 'idle') { state = 'thinking'; text = thinking === 'look' ? 'Looking at the photo' : 'Thinking'; }
    else if (!ctx.listener.supported) { state = 'novoice'; text = 'Voice is not available here: tap Type'; }
    else if (!micMuted) { state = interim ? 'hearing' : 'listening'; text = interim ? 'Hearing you' : 'Listening, go ahead'; }
    else { state = 'idle'; text = 'Tap the mic to talk'; }
    status.dataset.state = state;
    if (shownState !== state) { statusIc.innerHTML = STATE_ICON[state]; shownState = state; }
    if (statusText.textContent !== text) statusText.textContent = text;
    $v('[data-act=skip-voice]').classList.toggle('hidden', state !== 'speaking');
    const live = state === 'listening' || state === 'hearing';
    micBtn.classList.toggle('on', live);
    micBtn.classList.toggle('armed', !micMuted && !live);
    micBtn.setAttribute('aria-label', micMuted ? 'Microphone off. Tap to talk to Glance.'
      : live ? 'Listening. Tap to turn the microphone off.' : 'Microphone on: listens when Glance stops. Tap to turn it off.');
  }

  // ---------- speech + listening ----------
  // The mic is off until the user taps it.
  let micMuted = true;
  const offWord = ctx.speaker.onWord((text, idx) => {
    if (text !== speakingText) { speakingText = text; thinking = 'idle'; interim = ''; waitingIntro = false; }
    speakingAt = idx;
    paintTranscript();
  });
  const offSpeaking = ctx.speaker.onSpeaking((s) => {
    if (s) { ctx.listener.pause(); paintStatus(); return; }
    // Speech is over (finished or skipped), so the intro is too: show what the models are really doing.
    waitingIntro = false;
    thinking = ctx.bus.phase;
    speakingAt = Number.MAX_SAFE_INTEGER;
    paintTranscript();
    speakingText = '';
    if (!micMuted) ctx.listener.resume();
    paintStatus();
  });
  const offPhase = ctx.bus.onPhase((p) => { thinking = waitingIntro && p === 'idle' ? 'look' : p; paintTranscript(); });

  // One spoken question can span several recognition results (Android's recogniser stops after a short pause and is
  // restarted). They are collected here, and the question ends after SILENCE_MS with no new words, once something
  // was said: then the mic turns itself off and the Retry / Send pop-up shows what was heard. "No new words", not
  // silence: a recogniser event that repeats the same text (background noise) does not keep the mic open.
  const SILENCE_MS = 1000;
  let heard = '';
  let silenceTimer = 0;
  const joinSaid = (...xs: string[]) => xs.map((x) => x.trim()).filter(Boolean).join(' ');
  function armSilence() {
    window.clearTimeout(silenceTimer);
    silenceTimer = window.setTimeout(endUtterance, SILENCE_MS);
  }
  function clearUtterance() {
    window.clearTimeout(silenceTimer);
    silenceTimer = 0;
    heard = '';
    interim = '';
  }
  function setMic(on: boolean) {
    micMuted = !on;
    micBtn.setAttribute('aria-pressed', String(on));
  }
  function endUtterance() {
    // `interim` already holds the whole question so far (earlier parts plus the latest words).
    const t = (interim || heard).trim();
    clearUtterance();
    if (!t || micMuted) { paintTranscript(); return; }
    pending = t;
    setMic(false);
    ctx.listener.pause();
    paintTranscript();
    showConfirm(true);
  }
  function listen() {
    if (!ctx.listener.supported) { micBtn.disabled = true; return; }
    ctx.listener.start({
      onInterim: (t) => {
        if (micMuted || pending) return;
        const now = joinSaid(heard, t);
        if (now === interim) return; // no new words
        interim = now;
        armSilence();
        paintTranscript();
      },
      onError: (e) => {
        // Blocked or unavailable microphone: turn the mic off and say so, instead of showing "Listening".
        if (!/not-allowed|service-not-allowed|audio-capture|permission|denied/i.test(e)) return;
        clearUtterance();
        setMic(false);
        ctx.listener.pause();
        showNote('Microphone is blocked: allow it, or tap Type');
      },
      onFinal: (t) => {
        if (micMuted || pending || !t.trim()) { paintStatus(); return; }
        // Part of the question: keep listening until SILENCE_MS with no new words. A final that only confirms the
        // words already shown (the usual case) is not new, so it doesn't restart the wait.
        const before = interim;
        heard = joinSaid(heard, t);
        interim = heard;
        if (interim !== before || !silenceTimer) armSilence();
        paintTranscript();
      },
    });
    // Don't listen to Glance's own voice (the intro may still be playing).
    if (ctx.speaker.speaking || micMuted) ctx.listener.pause();
  }

  async function ask(text: string) {
    const q = text.trim();
    if (!q) return;
    ctx.speaker.cancel();
    if (asking) cancelPhoto();
    showAll = false; // a new answer: show what it is about
    interim = q;
    paintTranscript();
    interim = '';
    const turn = await session.ask(q);
    // Voice commands are answered by plain code on this device: they count as local replies in the savings.
    if (turn && turn.source === 'rules' && !turn.look) {
      ctx.meter.addLocal({ kind: 'rules', inTok: Math.ceil(q.length / 4), outTok: Math.ceil(turn.said.length / 4), ms: turn.ms });
    }
    paintAll();
  }

  // ---------- photo when the cloud asks ----------
  let asking = false;
  let photoResolve: ((f: Frame) => void) | null = null;
  let photoReject: ((e: Error) => void) | null = null;
  function setAsking(on: boolean) {
    asking = on;
    camBtn.classList.toggle('asking', on);
    camBtn.classList.toggle('pulse', on);
    camBtn.querySelectorAll('.halo').forEach((h) => h.classList.toggle('hidden', !on));
    camBtn.setAttribute('aria-label', on ? 'Take the photo the cloud asked for' : 'Open the camera');
    if (on) setWho('cloud');
    paintStep();
  }
  function cancelPhoto() {
    photoReject?.(new Error(PHOTO_SKIPPED));
    photoResolve = photoReject = null;
    setAsking(false);
  }
  function setCloud(on: boolean) {
    session.setCloudMode(on);
    cloudBtn.setAttribute('aria-pressed', String(on));
    $v('[data-el=banner]').classList.toggle('hidden', !on);
    ctx.bus.aiWho = on ? 'cloud' : 'device';
  }
  async function openCam(hint?: { lookFor: string; question: string; exact?: boolean }) {
    ctx.listener.pause();
    try {
      const f = await openCamera(ctx, 'again').result;
      ctx.frames.give(f);
      // A photo means the user is asking the cloud: switch to cloud mode.
      setCloud(true);
      if (photoResolve) {
        const r = photoResolve;
        photoResolve = photoReject = null;
        setAsking(false);
        r(ctx.frames.take()!);
      } else {
        // The user chose to show the cloud something (or took the photo Glance offered).
        showAll = false;
        await session.lookNow(hint);
        paintAll();
      }
    } catch {
      /* closed the camera */
    } finally {
      if (!micMuted) ctx.listener.resume();
    }
  }

  // ---------- overlays ----------
  let overlay: HTMLElement | null = null;
  function closeOverlay() {
    if (!overlay) return;
    const o = overlay;
    overlay = null;
    o.querySelectorAll('.dropdown,.sheet').forEach((d) => d.classList.remove('open'));
    pillBtn.setAttribute('aria-expanded', 'false');
    window.setTimeout(() => o.remove(), 360);
  }
  function openOverlay(html: string): HTMLElement {
    closeOverlay();
    const o = el(`<div>${html}</div>`);
    o.prepend(el('<button class="scrim" type="button" tabindex="-1" aria-label="Close" data-act="close-overlay"></button>'));
    view.append(o);
    overlay = o;
    requestAnimationFrame(() => o.querySelectorAll('.dropdown,.sheet').forEach((d) => d.classList.add('open')));
    return o;
  }

  function allLines(): Line[] {
    const out: Line[] = [];
    for (let n = 1; n <= reached; n++) out.push(...linesFor(n));
    return out;
  }
  function logRows(lines: Line[], big: boolean) {
    let lastStep = 0;
    return lines.map((l, i) => {
      const sc = l.step < st.currentStep ? 'done' : l.step === st.currentStep ? 'now' : '';
      const head = big && l.step !== lastStep ? `<div class="grp ${sc}">STEP ${String(l.step).padStart(2, '0')}</div>` : '';
      lastStep = l.step;
      return `${head}<div class="log-row" data-i="${i}">${rowHtml(l, 16)}${big ? '' : `<span class="s ${sc}">${String(l.step).padStart(2, '0')}</span>`}<span class="x">${esc(l.text)}</span>
        <button class="gbtn soft" type="button" data-act="replay" data-i="${i}" aria-label="Replay">${icon('speaker', 15)}</button>
        <button class="gbtn soft" type="button" data-act="jump" data-i="${i}" aria-label="Continue from here">${icon('jump', 15)}</button></div>`;
    }).join('') || '<p class="log-empty">Nothing yet.</p>';
  }
  let logLines: Line[] = [];
  function openLog() {
    logLines = allLines();
    const sv = ctx.saved;
    const saved = !sv ? '' : sv.cloud ? 'Progress saved (Firestore)' : sv.device ? 'Progress saved on this device' : 'Progress not saved';
    const savedTitle = 'Text only: notes, step and conversation. Photos are never saved.' + (sv && sv.cloud === false ? ' Firestore save failed (check anonymous sign-in and the rules).' : '');
    const o = openOverlay(`<section class="dropdown glass" aria-label="Log"><div class="dd-head"><b>${icon('log', 18)}Log</b><span>
      <button class="gbtn soft" type="button" data-act="savings" aria-label="Hybrid savings">${icon('cloud', 16)}</button>
      <button class="gbtn soft" type="button" data-act="fulllog" aria-label="Full screen log">${icon('expand', 16)}</button>
      <button class="gbtn soft" type="button" data-act="close-overlay" aria-label="Close log">${icon('close', 16)}</button></span></div>
      <div class="dd-list">${logRows(logLines, false)}</div>${saved ? `<p class="label log-saved" title="${esc(savedTitle)}">${esc(saved)}</p>` : ''}</section>`);
    const list = $(o, '.dd-list');
    list.scrollTop = list.scrollHeight;
  }
  function openFullLog() {
    logLines = allLines();
    closeOverlay();
    const o = el(`<section class="fullscreen" aria-label="Full log"><div class="head"><b>${icon('log', 22)}Log</b>
      <button class="gbtn" type="button" data-act="close-full" aria-label="Close full log">${icon('close', 20)}</button></div>
      <div class="legend"><span><i class="you"></i>You</span><span><i class="device"></i>On device</span><span><i class="cloud"></i>Cloud</span>
      <span>${icon('action', 15)}Action</span><span>${icon('location', 15)}Location</span><span>${icon('inspect', 15)}Inspection</span><span>${icon('test', 15)}Testing</span></div>
      <div class="list">${logRows(logLines, true)}</div></section>`);
    view.append(o);
  }

  let picked = st.currentStep;
  function openSteps() {
    picked = st.currentStep;
    const rows = (st.scene?.steps ?? []).map((s) => {
      const locked = s.n > reached;
      const cls = [s.n < st.currentStep ? 'done' : '', s.n === st.currentStep ? 'now' : '', s.n === picked ? 'sel' : ''].join(' ');
      return `<button class="step-opt ${cls}" type="button" role="option" data-act="pick" data-n="${s.n}" aria-selected="${s.n === picked}" ${locked ? 'disabled aria-disabled="true"' : ''}>
        <span class="n">${String(s.n).padStart(2, '0')}</span><span class="x">${esc(s.instruction)}</span><span class="k">${icon(KIND_ICON[s.kind ?? 'action'], 17)}</span>
        ${locked ? `<svg class="lock" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="square" role="img" aria-label="Locked until you reach it"><path d="M5 11h14v10H5z"></path><path d="M8 11V8a4 4 0 0 1 8 0v3"></path></svg>` : ''}</button>`;
    }).join('');
    openOverlay(`<section class="dropdown glass" aria-label="Steps"><div class="dd-list" role="listbox" aria-label="Steps">${rows}</div>
      <button class="primary" type="button" data-act="confirm-step">Go to step&nbsp;<span data-el="picked">${picked}</span></button></section>`);
    pillBtn.setAttribute('aria-expanded', 'true');
  }

  function openText() {
    const o = openOverlay(`<section class="sheet glass" aria-label="Type a question"><div class="handle"><i></i></div>
      <form class="sheet-row" data-el="form">
        <button class="gbtn soft cam-attach" type="button" data-act="camera" aria-label="Attach a photo for the cloud">${icon('camera', 20)}</button>
        <label class="sheet-field"><span class="sr-only">Question</span><input type="text" placeholder="Ask Glance" enterkeyhint="send" autocomplete="off">
        <button class="gbtn send-btn" type="submit" aria-label="Send">${icon('send', 18, 2.4)}</button></label>
      </form>
      <button class="back-voice" type="button" data-act="close-overlay">${icon('mic', 16)}Back to voice</button></section>`);
    const input = $<HTMLInputElement>(o, 'input');
    window.setTimeout(() => input.focus({ preventScroll: true }), 300);
    $(o, 'form').addEventListener('submit', (e) => {
      e.preventDefault();
      const q = input.value.trim();
      if (!q) return;
      input.value = '';
      closeOverlay();
      void ask(q);
    });
  }

  function openExit() {
    openOverlay(`<div class="modal-wrap fadein"><section class="modal glass" role="alertdialog" aria-label="Start over?">
      <span class="ic">${icon('exit', 26)}</span><h2>Start over?</h2><p>The guide and the log will be cleared.</p>
      <div class="row"><button class="secondary" type="button" data-act="close-overlay">Keep going</button><button class="primary" type="button" data-act="restart">Start over</button></div>
      </section></div>`);
  }

  // ---------- actions ----------
  view.addEventListener('click', (e) => {
    const t = (e.target as HTMLElement).closest<HTMLElement>('[data-act]');
    if (!t) return;
    const i = Number(t.dataset.i);
    switch (t.dataset.act) {
      case 'log': overlay ? closeOverlay() : openLog(); break;
      case 'fulllog': openFullLog(); break;
      case 'savings': closeOverlay(); openSavings(ctx, view); break;
      case 'close-full': view.querySelector('.fullscreen')?.remove(); break;
      case 'steps': overlay ? closeOverlay() : openSteps(); break;
      case 'pick': {
        picked = Number(t.dataset.n);
        overlay?.querySelectorAll<HTMLElement>('.step-opt').forEach((b) => { const on = Number(b.dataset.n) === picked; b.classList.toggle('sel', on); b.setAttribute('aria-selected', String(on)); });
        const p = overlay?.querySelector('[data-el=picked]');
        if (p) p.textContent = String(picked);
        break;
      }
      case 'confirm-step': closeOverlay(); void goTo(Math.min(picked, reached)); break;
      case 'close-overlay': closeOverlay(); break;
      // Stop speaking; the whole line stays on screen to read.
      case 'skip-voice': ctx.speaker.cancel(); break;
      case 'speed': {
        const next = SPEEDS[(SPEEDS.indexOf(ctx.speaker.speed) + 1) % SPEEDS.length];
        ctx.speaker.speed = next;
        t.innerHTML = speedLabel(next);
        t.setAttribute('aria-label', `Speech speed ${next} times`);
        break;
      }
      case 'skip-photo': cancelPhoto(); break;
      case 'zoom-photo': openPhoto(); break;
      case 'all-marks': showAll = !showAll; paintStep(); break;
      case 'hint-skip': hintSkipped = hintTurn()?.at ?? 0; paintStep(); break;
      case 'hint-photo': {
        const t = hintTurn();
        hintSkipped = t?.at ?? 0;
        // A "done" check names the finished step itself; other offers go with the question that led to them.
        void openCam(t ? (t.photoAsk ? { ...t.photoAsk, exact: true } : { lookFor: t.photoHint!, question: t.heard }) : undefined);
        break;
      }
      case 'retry-q':
      case 'confirm-q': {
        const q = pending;
        pending = '';
        showConfirm(false);
        clearUtterance();
        if (t.dataset.act === 'confirm-q') {
          // Sent: the mic stays off until the user taps it for the next question.
          void ask(q);
        } else {
          // Say it again: the mic comes back on.
          setMic(true);
          ctx.speaker.cancel();
          ctx.listener.resume();
          paintTranscript();
          paintStatus();
        }
        break;
      }
      case 'text': openText(); break;
      case 'exit': openExit(); break;
      case 'restart': closeOverlay(); onRestart(); break;
      case 'back': void goTo(st.currentStep - 1); break;
      case 'done':
        if (st.currentStep >= total()) { onFinish(); break; }
        void goTo(st.currentStep + 1);
        break;
      case 'cloud': {
        const on = !session.cloudMode;
        setCloud(on);
        break;
      }
      case 'camera': closeOverlay(); void openCam(); break;
      case 'mic':
        setMic(micMuted);
        // Turning the mic on interrupts Glance, so it never listens to its own voice. Turning it off drops what was
        // heard so far (nothing is sent without the Send tick).
        if (micMuted) { ctx.listener.pause(); clearUtterance(); paintTranscript(); }
        else { ctx.speaker.cancel(); ctx.listener.resume(); }
        paintStatus();
        break;
      case 'replay': {
        const l = logLines[i];
        if (!l) break;
        view.querySelectorAll('.log-row').forEach((r) => r.classList.toggle('playing', Number((r as HTMLElement).dataset.i) === i));
        ctx.bus.aiWho = l.who === 'user' ? 'device' : l.who;
        ctx.speaker.cancel();
        void ctx.speaker.say(l.text);
        break;
      }
      case 'jump': {
        const l = logLines[i];
        if (!l) break;
        closeOverlay();
        view.querySelector('.fullscreen')?.remove();
        void goTo(l.step);
        break;
      }
    }
  });

  async function goTo(n: number) {
    if (n < 1 || n > total() || n > reached + 1) return;
    // Moving on skips a photo the cloud asked for, so the step change isn't stuck behind it.
    if (asking) cancelPhoto();
    // An offered photo belongs to the step being left: drop it, like a photo request.
    hintSkipped = hintTurn()?.at ?? hintSkipped;
    // Stop talking about the old step right away, so the new one isn't queued behind it.
    ctx.speaker.cancel();
    showAll = false;
    ctx.bus.aiWho = 'device';
    reached = Math.max(reached, n);
    const p = session.goTo(n);
    paintAll();
    await p;
    paintAll();
  }

  const offUpdate = onSessionUpdate(() => paintAll());
  function paintAll() {
    paintStep();
    paintTranscript();
    // "Slower" / "faster" voice commands change the speed too.
    if (speedBtn.dataset.speed !== String(ctx.speaker.speed)) {
      speedBtn.dataset.speed = String(ctx.speaker.speed);
      speedBtn.innerHTML = speedLabel(ctx.speaker.speed);
      speedBtn.setAttribute('aria-label', `Speech speed ${ctx.speaker.speed} times`);
    }
  }

  ctx.root.append(view);
  setWho('device');
  paintAll();
  listen();

  return {
    el: view,
    requestPhoto() {
      return new Promise<Frame>((resolve, reject) => {
        photoResolve = resolve;
        photoReject = reject;
        setAsking(true);
      });
    },
    ask,
    openCamera: openCam,
    setHidden(h: boolean) {
      view.classList.toggle('hidden', h);
      if (h) ctx.listener.pause(); else if (!micMuted) ctx.listener.resume();
    },
    destroy() {
      cancelPhoto();
      window.clearTimeout(silenceTimer);
      offWord(); offSpeaking(); offPhase(); offUpdate();
      ctx.listener.stop();
      leave(view);
    },
  };
}

// Session updates are broadcast by the app; screens subscribe here.
const updateListeners = new Set<() => void>();
export function emitSessionUpdate() {
  updateListeners.forEach((l) => l());
}
function onSessionUpdate(cb: () => void): () => void {
  updateListeners.add(cb);
  return () => updateListeners.delete(cb);
}
