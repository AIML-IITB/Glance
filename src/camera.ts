// Camera capture: rear camera preferred, ~1280x720, frames returned as base64 JPEG (never stored).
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

export function createCamera(): Camera {
  let stream: MediaStream | null = null;
  let videoEl: HTMLVideoElement | null = null;

  // Closure (not `this.stop`) so the methods still work when destructured or passed as callbacks.
  const stop = (): void => {
    stream?.getTracks().forEach((t) => t.stop());
    stream = null;
    if (videoEl) videoEl.srcObject = null;
    videoEl = null;
  };

  return {
    async start(video: HTMLVideoElement): Promise<void> {
      if (!navigator.mediaDevices?.getUserMedia) {
        throw new Error('This browser cannot use the camera (needs HTTPS or localhost).');
      }
      stop();
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          audio: false,
          video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } },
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
    },

    stop,

    async capture(maxSide = 1280): Promise<Frame> {
      if (!stream || !videoEl) throw new Error('The camera is not running.');
      const vw = videoEl.videoWidth;
      const vh = videoEl.videoHeight;
      if (!vw || !vh) throw new Error('The camera has not produced a picture yet. Try again in a moment.');
      const scale = Math.min(1, maxSide / Math.max(vw, vh));
      const width = Math.max(1, Math.round(vw * scale));
      const height = Math.max(1, Math.round(vh * scale));
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('Could not read the camera picture.');
      ctx.drawImage(videoEl, 0, 0, width, height);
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
