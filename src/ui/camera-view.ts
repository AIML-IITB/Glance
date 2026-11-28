// Full-screen camera: tap (or Space/Enter) for a photo, gallery, flash. Photos only, no video.
// Nothing is saved: frames stay in memory.
import type { Frame } from '../types';
import type { Ctx } from './ctx';
import { $, el, leave, esc } from './dom';
import { icon } from './icons';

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
  <div class="cam-frame" data-el="frame"><video playsinline muted></video></div>
  <div class="shade-top"></div><div class="shade-bottom"></div>
  <p class="cam-error hidden" role="alert"></p>
  <div class="topbar">
    ${mode === 'again'
      ? `<button class="gbtn" type="button" data-act="close" aria-label="Close the camera">${icon('close', 20)}</button>`
      : '<span class="cam-spacer"></span>'}
    <button class="gbtn hidden" type="button" data-act="flash" aria-label="Flash" aria-pressed="false">${icon('flash', 20)}</button>
  </div>
  <div class="cam-subtitle hidden" data-el="sub"><span class="chip-user">${icon('user', 16, 2.4)}</span><p data-el="subtext"></p></div>
  <div class="zoom-chips hidden" role="group" aria-label="Zoom" data-el="zoom"></div>
  <div class="cam-controls">
    <label class="gallery-btn" aria-label="Choose from gallery">${icon('gallery', 22)}<input type="file" accept="image/*" class="sr-only" data-el="file"></label>
    <button class="shutter" type="button" data-el="shutter" aria-label="Take a photo. Space works too.">
      <svg width="84" height="84" viewBox="0 0 84 84" aria-hidden="true"><circle cx="42" cy="42" r="39" fill="none"></circle></svg>
      <span class="core"></span>
    </button>
    ${mode === 'first'
      ? `<button class="mic-toggle" type="button" data-act="mic" aria-pressed="false" aria-label="Microphone off. Tap to say what you want to fix.">${icon('mic', 22)}</button>`
      : `<button class="gbtn wide" type="button" data-act="mic" aria-label="Back to the talk screen">${icon('camera', 22)}</button>`}
  </div>
</section>`);

  const video = $<HTMLVideoElement>(view, 'video');
  const shutter = $<HTMLButtonElement>(view, '[data-el=shutter]');
  const flashBtn = $<HTMLButtonElement>(view, '[data-act=flash]');
  const errorEl = $(view, '.cam-error');
  const sub = $(view, '[data-el=sub]');
  const subtext = $(view, '[data-el=subtext]');

  let resolve!: (f: Frame) => void;
  let reject!: (e: Error) => void;
  const result = new Promise<Frame>((res, rej) => { resolve = res; reject = rej; });
  result.catch(() => undefined); // closing is a normal outcome
  let settled = false;
  let busy = false;
  let listening = false;
  let deferStop = false;
  let goalText = '';

  const showError = (msg: string) => { errorEl.textContent = msg; errorEl.classList.remove('hidden'); };

  const micBtn = $<HTMLButtonElement>(view, '[data-act=mic]');
  const setMic = (on: boolean) => {
    micBtn.classList.toggle('on', on);
    micBtn.setAttribute('aria-pressed', String(on));
    micBtn.setAttribute('aria-label', on ? 'Microphone on. Tap to stop.' : 'Microphone off. Tap to say what you want to fix.');
  };
  const startListening = () => {
    if (mode !== 'first' || listening || !ctx.listener.supported) return;
    listening = true;
    setMic(true);
    sub.classList.remove('hidden');
    ctx.listener.start({
      onFinal: (t) => { goalText = `${goalText} ${t}`.trim(); subtext.textContent = goalText; onGoal?.(goalText, true); },
      onInterim: (t) => { subtext.innerHTML = `${esc(goalText)} <span class="interim">${esc(t)}</span>`; onGoal?.(`${goalText} ${t}`.trim(), false); },
    });
  };
  const stopListening = () => {
    if (!listening) return;
    listening = false;
    if (mode === 'first') setMic(false);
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

  async function shoot() {
    if (settled || busy) return;
    busy = true;
    ctx.initNano();
    const f = await grab();
    busy = false;
    if (!f) return;
    // Let the recogniser deliver the last words after the camera closes.
    deferStop = listening;
    if (deferStop) window.setTimeout(stopListening, 900);
    finish(f);
  }

  shutter.addEventListener('click', () => void shoot());
  // Space anywhere on the camera screen works like the shutter.
  const onKey = (e: KeyboardEvent) => {
    if (e.key !== ' ' || e.repeat || (e.target as HTMLElement)?.closest('input,button,label')) return;
    e.preventDefault();
    void shoot();
  };
  window.addEventListener('keydown', onKey);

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
    if (!deferStop) stopListening();
    window.removeEventListener('keydown', onKey);
    ro.disconnect();
    ctx.camera.stop();
    leave(view);
  }

  // ---------- what you see is what is sent: the frame takes the stream's own shape ----------
  const frameEl = $(view, '[data-el=frame]');
  function fitFrame() {
    const vw = video.videoWidth, vh = video.videoHeight;
    if (!vw || !vh) return;
    const r = view.getBoundingClientRect();
    // Room between the top bar and the controls, so no part of the photo hides behind a button.
    const top = 72, bottom = 196, side = 0;
    const aw = r.width - side * 2, ah = Math.max(120, r.height - top - bottom);
    const k = Math.min(aw / vw, ah / vh);
    const w = vw * k, h = vh * k;
    Object.assign(frameEl.style, { width: `${w}px`, height: `${h}px`, left: `${(r.width - w) / 2}px`, top: `${top + (ah - h) / 2}px` });
  }
  video.addEventListener('loadedmetadata', fitFrame);
  video.addEventListener('resize', fitFrame);
  const ro = new ResizeObserver(fitFrame);
  ro.observe(view);

  // ---------- zoom: chips and pinch ----------
  const zoomEl = $(view, '[data-el=zoom]');
  const fmt = (z: number) => `${Number.isInteger(Math.round(z * 10) / 10) ? Math.round(z) : (Math.round(z * 10) / 10).toFixed(1)}×`;
  function paintZoom() {
    const z = ctx.camera.zoom;
    zoomEl.querySelectorAll<HTMLButtonElement>('button').forEach((b) => {
      const on = Math.abs(Number(b.dataset.z) - z) < 0.05;
      b.setAttribute('aria-pressed', String(on));
    });
    const live = zoomEl.querySelector('[data-el=zlive]');
    if (live) live.textContent = fmt(z);
  }
  function buildZoom() {
    const { min, max } = ctx.camera.zoomRange();
    const levels = [min < 1 ? min : null, 1, 2, 3].filter((z): z is number => z !== null && z >= min - 1e-6 && z <= max + 1e-6);
    if (levels.length < 2) return;
    zoomEl.innerHTML = levels.map((z) => `<button type="button" data-z="${z}" aria-pressed="false" aria-label="Zoom ${fmt(z)}">${fmt(z)}</button>`).join('')
      + '<span class="zoom-live" data-el="zlive" aria-live="polite"></span>';
    zoomEl.classList.remove('hidden');
    paintZoom();
  }
  zoomEl.addEventListener('click', (e) => {
    const b = (e.target as HTMLElement).closest<HTMLButtonElement>('button[data-z]');
    if (b) void ctx.camera.setZoom(Number(b.dataset.z)).then(paintZoom);
  });
  // Pinch on the picture: two fingers apart to zoom in, together to zoom out.
  const pts = new Map<number, { x: number; y: number }>();
  let pinchStart = 0, zoomStart = 1, pending = false;
  const dist = () => { const [a, b] = [...pts.values()]; return Math.hypot(a.x - b.x, a.y - b.y); };
  frameEl.addEventListener('pointerdown', (e) => { pts.set(e.pointerId, { x: e.clientX, y: e.clientY }); if (pts.size === 2) { pinchStart = dist(); zoomStart = ctx.camera.zoom; } });
  frameEl.addEventListener('pointermove', (e) => {
    if (!pts.has(e.pointerId)) return;
    pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pts.size !== 2 || !pinchStart || pending) return;
    pending = true;
    requestAnimationFrame(() => { pending = false; void ctx.camera.setZoom(zoomStart * (dist() / pinchStart)).then(paintZoom); });
  });
  const lift = (e: PointerEvent) => { pts.delete(e.pointerId); if (pts.size < 2) pinchStart = 0; };
  frameEl.addEventListener('pointerup', lift);
  frameEl.addEventListener('pointercancel', lift);

  ctx.root.append(view);
  ctx.camera.start(video).then(() => {
    fitFrame();
    buildZoom();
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
