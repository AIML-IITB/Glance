// Speech in: Web Speech API, en-US, continuous, auto-restart while started. Prefers on-device recognition.
import type { Listener } from '../contracts';

type Handlers = Parameters<Listener['start']>[0];

/** Listener plus pause/resume so the speaker can mute it while Glance talks. */
export interface PausableListener extends Listener {
  pause(): void;
  resume(): void;
}

export function createListener(): PausableListener {
  const g = globalThis as any;
  const Ctor = g.SpeechRecognition ?? g.webkitSpeechRecognition;
  const supported = typeof Ctor === 'function';
  let onDevice = false;
  let rec: any = null;
  let wanted = false; // user wants listening
  let paused = false;
  let running = false;
  let handlers: Handlers | null = null;

  async function detectOnDevice(r: any) {
    try {
      const avail = Ctor.available;
      if (typeof avail !== 'function') return;
      const res = await avail.call(Ctor, { langs: ['en-US'], processLocally: true });
      if (res === 'available' || res === 'readily' || res === true) {
        if ('processLocally' in r) {
          r.processLocally = true;
          onDevice = r.processLocally === true;
        }
      }
    } catch {
      /* leave onDevice false */
    }
  }

  function begin() {
    if (!rec || running || !wanted || paused) return;
    try {
      rec.start();
      running = true;
    } catch {
      /* already started */
    }
  }

  function build() {
    const r = new Ctor();
    r.lang = 'en-US';
    r.continuous = true;
    r.interimResults = true;
    r.onresult = (ev: any) => {
      for (let i = ev.resultIndex; i < ev.results.length; i++) {
        const res = ev.results[i];
        const text = String(res[0]?.transcript ?? '').trim();
        if (!text) continue;
        if (res.isFinal) handlers?.onFinal(text);
        else handlers?.onInterim?.(text);
      }
    };
    r.onerror = (ev: any) => {
      const e = String(ev?.error ?? 'error');
      if (e === 'not-allowed' || e === 'service-not-allowed') wanted = false;
      if (e !== 'no-speech' && e !== 'aborted') handlers?.onError?.(e);
    };
    r.onend = () => {
      running = false;
      if (wanted && !paused) setTimeout(begin, 150);
    };
    return r;
  }

  return {
    supported,
    get onDevice() {
      return onDevice;
    },
    start(h) {
      if (!supported) {
        h.onError?.('Speech recognition is not supported in this browser.');
        return;
      }
      handlers = h;
      wanted = true;
      if (!rec) {
        rec = build();
        void detectOnDevice(rec);
      }
      begin();
    },
    stop() {
      wanted = false;
      if (rec) {
        try {
          rec.stop();
        } catch {
          /* ignore */
        }
      }
    },
    pause() {
      paused = true;
      if (rec && running) {
        try {
          rec.abort ? rec.abort() : rec.stop();
        } catch {
          /* ignore */
        }
      }
    },
    resume() {
      paused = false;
      setTimeout(begin, 200);
    },
  };
}
