// Camera capture: rear camera preferred, frames returned as base64 JPEG (never stored).
// The stream is asked for in 4:3: phone sensors are 4:3, and a 16:9 stream is a crop of the sensor (a friend's
// phone showed the old 1280x720 preview as "too zoomed in"). Zoom uses the camera's own zoom where the browser
// offers it, otherwise a centred crop that the capture applies too, so the photo always matches the preview.
import type { Camera } from './contracts';
import type { Frame } from './types';

function describeError(err: unknown): Error {
  const name = (err as { name?: string })?.name ?? '';
  if (name === 'NotAllowedError' || name === 'SecurityError' || name === 'PermissionDeniedError') {
    return new Error('Camera permission was denied. Allow camera access in the browser address bar and try again.');
  }
  if (name === 'NotFoundError' || name === 'OverconstrainedError' || name === 'DevicesNotFoundError') {
    return new Error('No camera was found on this device.');
  }
  if (name === 'NotReadableError' || name === 'AbortError') {
    return new Error('The camera is busy or cannot be opened. Close other apps that use it and try again.');
  }
  return new Error(`Could not start the camera: ${(err as Error)?.message ?? String(err)}`);
}

/** The camera plus zoom (UI-level; the Camera contract stays as it is). */
export interface ZoomCamera extends Camera {
  /** What the UI can offer. native = the camera's own (optical/sensor) zoom; otherwise a crop of the frame. */
  zoomRange(): { min: number; max: number; native: boolean };
  readonly zoom: number;
  /** Sets the zoom (clamped to the range) and returns the value used. */
  setZoom(z: number): Promise<number>;
}

/** Digital zoom: the part of a w x h frame that a zoom of z shows, centred. */
export function cropFor(w: number, h: number, z: number): { sx: number; sy: number; sw: number; sh: number } {
  const k = Math.max(1, z);
  const sw = w / k;
  const sh = h / k;
  return { sx: (w - sw) / 2, sy: (h - sh) / 2, sw, sh };
}

const DIGITAL_MAX = 3;

export function createCamera(): ZoomCamera {
  let stream: MediaStream | null = null;
  let videoEl: HTMLVideoElement | null = null;
  let zoom = 1;
  let native: { min: number; max: number } | null = null;
  const track = () => stream?.getVideoTracks()[0];
  const applyDigital = () => { if (videoEl) videoEl.style.transform = !native && zoom > 1 ? `scale(${zoom})` : ''; };

  // Closure (not `this.stop`) so the methods still work when destructured or passed as callbacks.
  const stop = (): void => {
    stream?.getTracks().forEach((t) => t.stop());
    stream = null;
    if (videoEl) { videoEl.srcObject = null; videoEl.style.transform = ''; }
    videoEl = null;
    zoom = 1;
    native = null;
  };

  return {
    async start(video: HTMLVideoElement, opts?: { deviceId?: string }): Promise<void> {
      if (!navigator.mediaDevices?.getUserMedia) {
        throw new Error('This browser cannot use the camera (needs HTTPS or localhost).');
      }
      stop();
      try {
        // 4:3 asks for the whole sensor (the widest view); the capture still scales to 1280 on the long side.
        const size = { width: { ideal: 1920 }, height: { ideal: 1440 }, aspectRatio: { ideal: 4 / 3 } };
        stream = await navigator.mediaDevices.getUserMedia({
          audio: false,
          video: opts?.deviceId
            ? { deviceId: { exact: opts.deviceId }, ...size }
            : { facingMode: { ideal: 'environment' }, ...size },
        });
      } catch (err) {
        throw describeError(err);
      }
      videoEl = video;
      video.srcObject = stream;
      video.muted = true;
      video.setAttribute('playsinline', 'true');
      try {
        await video.play();
      } catch (err) {
        stop();
        throw describeError(err);
      }
      // The camera's own zoom, if the browser exposes it (Chrome on many Android phones does).
      const caps = (track()?.getCapabilities?.() ?? {}) as { zoom?: { min: number; max: number } };
      native = caps.zoom && caps.zoom.max > caps.zoom.min ? { min: caps.zoom.min, max: caps.zoom.max } : null;
      zoom = native ? Math.min(native.max, Math.max(native.min, 1)) : 1;
      if (native) await track()?.applyConstraints({ advanced: [{ zoom } as MediaTrackConstraintSet] }).catch(() => { native = null; });
      applyDigital();
    },

    zoomRange() {
      return native ? { min: native.min, max: native.max, native: true } : { min: 1, max: DIGITAL_MAX, native: false };
    },
    get zoom() { return zoom; },
    async setZoom(z: number) {
      const r = this.zoomRange();
      const next = Math.min(r.max, Math.max(r.min, z));
      if (native) {
        try {
          await track()?.applyConstraints({ advanced: [{ zoom: next } as MediaTrackConstraintSet] });
        } catch {
          native = null; // the camera refused: fall back to the crop
        }
      }
      zoom = native ? next : Math.min(DIGITAL_MAX, Math.max(1, next));
      applyDigital();
      return zoom;
    },

    stop,

    async capture(maxSide = 1280): Promise<Frame> {
      if (!stream || !videoEl) throw new Error('The camera is not running.');
      const vw = videoEl.videoWidth;
      const vh = videoEl.videoHeight;
      if (!vw || !vh) throw new Error('The camera has not produced a picture yet. Try again in a moment.');
      // Digital zoom: send only the part of the frame the preview shows.
      const { sx, sy, sw, sh } = native ? { sx: 0, sy: 0, sw: vw, sh: vh } : cropFor(vw, vh, zoom);
      const scale = Math.min(1, maxSide / Math.max(sw, sh));
      const width = Math.max(1, Math.round(sw * scale));
      const height = Math.max(1, Math.round(sh * scale));
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('Could not read the camera picture.');
      ctx.drawImage(videoEl, sx, sy, sw, sh, 0, 0, width, height);
      const url = canvas.toDataURL('image/jpeg', 0.85);
      const base64 = url.slice(url.indexOf(',') + 1);
      return { base64, mimeType: 'image/jpeg', width, height };
    },

    get active(): boolean {
      return !!stream && stream.getTracks().some((t) => t.readyState === 'live');
    },
  };
}

/**
 * A photo the user picked instead of the live camera, scaled like a camera frame (longest side maxSide) and
 * re-encoded as JPEG. Kept in memory only, like camera frames.
 */
export async function frameFromFile(file: Blob, maxSide = 1280): Promise<Frame> {
  if (!file.type.startsWith('image/')) throw new Error('That file is not a photo. Pick a JPEG, PNG or WebP image.');
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
  } catch {
    throw new Error('Could not open that photo. Try a JPEG or PNG.');
  }
  const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height));
  const width = Math.max(1, Math.round(bitmap.width * scale));
  const height = Math.max(1, Math.round(bitmap.height * scale));
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Could not read the photo.');
  ctx.drawImage(bitmap, 0, 0, width, height);
  bitmap.close();
  const url = canvas.toDataURL('image/jpeg', 0.85);
  return { base64: url.slice(url.indexOf(',') + 1), mimeType: 'image/jpeg', width, height };
}
