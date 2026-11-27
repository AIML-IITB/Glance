// Full-screen camera: click/tap for a photo, hold (pointer, Space or Enter) to record, gallery, flash.
// "Recording" grabs a frame every half second while held; the last one is sent (looks take one frame).
// Nothing is saved: frames stay in memory.
import type { Frame } from '../types';
import type { Ctx } from './ctx';
import { $, el, leave, esc } from './dom';
import { icon } from './icons';

const HOLD_MS = 350;
const RECORD_EVERY_MS = 500;
const RECORD_MAX_MS = 6000;
const RING = 2 * Math.PI * 42;

export type CameraMode = 'first' | 'again';

export interface CameraView {
  el: HTMLElement;
  /** Resolves with the frame the user took; rejects if they close the camera. */
  result: Promise<Frame>;
  close(): void;
}

export function openCamera(ctx: Ctx, mode: CameraMode, onGoal?: (text: string, final: boolean) => void): CameraView {
  const view = el(`
<section class="screen enter cam" aria-label="Camera">
  <video playsinline muted></video>
  <div class="shade-top"></div><div class="shade-bottom"></div>
  <p class="cam-error hidden" role="alert"></p>
  <div class="topbar">
    ${mode === 'again'
      ? `<button class="glass gbtn" type="button" data-act="close" aria-label="Close the camera">${icon('close', 20)}</button>`
      : '<span style="width:48px"></span>'}
    <span class="glass pill cond hidden" data-el="timer"><span class="rec-square"></span><span data-el="secs">0:00</span></span>
    <button class="glass gbtn hidden" type="button" data-act="flash" aria-label="Flash" aria-pressed="false">${icon('flash', 20)}</button>
  </div>
  <div class="cam-subtitle hidden" data-el="sub"><span class="chip-user">${icon('user', 16, 2.4)}</span><p data-el="subtext"></p></div>
  <div class="cam-controls">
    <label class="glass gallery-btn" aria-label="Choose from gallery">${icon('gallery', 22)}<input type="file" accept="image/*" class="sr-only" data-el="file"></label>
    <button class="shutter" type="button" data-el="shutter" aria-label="Click for a photo, hold to record. Space works too.">
      <svg width="92" height="92" viewBox="0 0 92 92" aria-hidden="true"><circle cx="46" cy="46" r="42" fill="none" stroke="rgba(255,255,255,0.85)" stroke-width="5"></circle>
      <circle class="ring-progress" cx="46" cy="46" r="42" fill="none" stroke="#FF7A1A" stroke-width="5" stroke-linecap="round" stroke-dasharray="${RING}" stroke-dashoffset="${RING}" transform="rotate(-90 46 46)"></circle></svg>
      <span class="core"></span>
    </button>
    <button class="glass gbtn" type="button" data-act="mic" style="width:56px;height:56px" aria-label="${mode === 'first' ? 'Say the goal' : 'Back to the talk screen'}">${icon(mode === 'first' ? 'mic' : 'camera', 22)}</button>
  </div>
  <div class="cam-hints"><span>${icon('tap', 14)}Photo</span><span>${icon('hold', 14)}Record</span></div>
</section>`);

  const video = $<HTMLVideoElement>(view, 'video');
  const shutter = $<HTMLButtonElement>(view, '[data-el=shutter]');
  const ringEl = $<SVGCircleElement>(view, '.ring-progress');
  const timer = $(view, '[data-el=timer]');
  const secs = $(view, '[data-el=secs]');
  const flashBtn = $<HTMLButtonElement>(view, '[data-act=flash]');
  const errorEl = $(view, '.cam-error');
  const sub = $(view, '[data-el=sub]');
  const subtext = $(view, '[data-el=subtext]');

  let resolve!: (f: Frame) => void;
  let reject!: (e: Error) => void;
  const result = new Promise<Frame>((res, rej) => { resolve = res; reject = rej; });
  result.catch(() => undefined); // closing is a normal outcome
  let settled = false;
  let pressAt = 0;
  let holdTimer = 0;
  let recTimer = 0;
  let recording = false;
  let recStart = 0;
  let lastFrame: Frame | null = null;
  let listening = false;
  let deferStop = false;
  let goalText = '';

  const showError = (msg: string) => { errorEl.textContent = msg; errorEl.classList.remove('hidden'); };

  const startListening = () => {
    if (mode !== 'first' || listening || !ctx.listener.supported) return;
    listening = true;
    sub.classList.remove('hidden');
    ctx.listener.start({
      onFinal: (t) => { goalText = `${goalText} ${t}`.trim(); subtext.textContent = goalText; onGoal?.(goalText, true); },
      onInterim: (t) => { subtext.innerHTML = `${esc(goalText)} <span style="color:rgba(237,238,239,0.55)">${esc(t)}</span>`; onGoal?.(`${goalText} ${t}`.trim(), false); },
    });
  };
  const stopListening = () => {
    if (!listening) return;
    listening = false;
    ctx.listener.stop();
  };

  const finish = (f: Frame) => {
    if (settled) return;
    settled = true;
    close();
    resolve(f);
  };

  async function grab(): Promise<Frame | null> {
    try {
      return await ctx.camera.capture();
    } catch (e) {
      showError((e as Error).message);
      return null;
    }
  }

  function stopRecording() {
    window.clearInterval(recTimer);
    recording = false;
    shutter.classList.remove('recording');
    timer.classList.add('hidden');
    ringEl.style.strokeDashoffset = String(RING);
  }

  async function pressStart() {
    if (settled || pressAt) return;
    ctx.initNano();
    pressAt = Date.now();
    holdTimer = window.setTimeout(async () => {
      recording = true;
      recStart = Date.now();
      shutter.classList.add('recording');
      timer.classList.remove('hidden');
      startListening();
      lastFrame = await grab();
      recTimer = window.setInterval(async () => {
        const ms = Date.now() - recStart;
        secs.textContent = `0:${String(Math.floor(ms / 1000)).padStart(2, '0')}`;
        ringEl.style.strokeDashoffset = String(RING * (1 - Math.min(1, ms / RECORD_MAX_MS)));
        const f = await grab();
        if (f) lastFrame = f;
        if (ms >= RECORD_MAX_MS) void pressEnd();
      }, RECORD_EVERY_MS);
    }, HOLD_MS);
  }

  async function pressEnd() {
    if (!pressAt) return;
    pressAt = 0;
    window.clearTimeout(holdTimer);
    if (recording) {
      stopRecording();
      const f = lastFrame ?? (await grab());
      // Let the recogniser deliver the last words after the camera closes.
      deferStop = listening;
      if (deferStop) window.setTimeout(stopListening, 900);
      if (f) finish(f);
      return;
    }
    const f = await grab();
    if (f) finish(f);
  }

  shutter.addEventListener('pointerdown', (e) => { e.preventDefault(); shutter.setPointerCapture(e.pointerId); void pressStart(); });
  shutter.addEventListener('pointerup', () => void pressEnd());
  shutter.addEventListener('pointercancel', () => void pressEnd());
  shutter.addEventListener('keydown', (e) => {
    if ((e.key === ' ' || e.key === 'Enter') && !e.repeat) { e.preventDefault(); void pressStart(); }
  });
  shutter.addEventListener('keyup', (e) => {
    if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); void pressEnd(); }
  });
  // Space anywhere on the camera screen works like the shutter.
  const onKey = (e: KeyboardEvent) => {
    if (e.key !== ' ' || (e.target as HTMLElement)?.closest('input,button,label')) return;
    e.preventDefault();
    if (e.type === 'keydown' && !e.repeat) void pressStart();
    if (e.type === 'keyup') void pressEnd();
  };
  window.addEventListener('keydown', onKey);
  window.addEventListener('keyup', onKey);

  $<HTMLInputElement>(view, '[data-el=file]').addEventListener('change', async (e) => {
    const file = (e.target as HTMLInputElement).files?.[0];
    if (!file) return;
    ctx.initNano();
    try {
      finish(await frameFromFile(file));
    } catch (err) {
      showError(`Could not read that picture: ${(err as Error).message}`);
    }
  });

  view.addEventListener('click', (e) => {
    const act = (e.target as HTMLElement).closest<HTMLElement>('[data-act]')?.dataset.act;
    if (act === 'close') cancel();
    if (act === 'mic') {
      if (mode === 'again') cancel();
      else if (listening) stopListening();
      else { ctx.initNano(); startListening(); }
    }
    if (act === 'flash') void toggleFlash();
  });

  let torchOn = false;
  const track = () => (video.srcObject as MediaStream | null)?.getVideoTracks()[0];
  async function toggleFlash() {
    const t = track();
    if (!t) return;
    torchOn = !torchOn;
    try {
      await t.applyConstraints({ advanced: [{ torch: torchOn } as MediaTrackConstraintSet] });
      flashBtn.classList.toggle('flash-on', torchOn);
      flashBtn.setAttribute('aria-pressed', String(torchOn));
    } catch {
      torchOn = false;
    }
  }

  function cancel() {
    if (settled) return;
    settled = true;
    close();
    reject(new Error('Camera closed'));
  }

  function close() {
    window.clearTimeout(holdTimer);
    stopRecording();
    if (!deferStop) stopListening();
    window.removeEventListener('keydown', onKey);
    window.removeEventListener('keyup', onKey);
    ctx.camera.stop();
    leave(view);
  }

  ctx.root.append(view);
  ctx.camera.start(video).then(() => {
    const caps = (track()?.getCapabilities?.() ?? {}) as { torch?: boolean };
    if (caps.torch) flashBtn.classList.remove('hidden');
    shutter.focus();
  }).catch((e: Error) => showError(`${e.message} You can still pick a photo from the gallery.`));

  return { el: view, result, close: cancel };
}

/** Reads a picked image into a frame (JPEG, longest side 1280). */
async function frameFromFile(file: File): Promise<Frame> {
  const bmp = await createImageBitmap(file);
  const scale = Math.min(1, 1280 / Math.max(bmp.width, bmp.height));
  const width = Math.max(1, Math.round(bmp.width * scale));
  const height = Math.max(1, Math.round(bmp.height * scale));
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const g = canvas.getContext('2d');
  if (!g) throw new Error('No canvas');
  g.drawImage(bmp, 0, 0, width, height);
  bmp.close();
  const url = canvas.toDataURL('image/jpeg', 0.85);
  return { base64: url.slice(url.indexOf(',') + 1), mimeType: 'image/jpeg', width, height };
}
