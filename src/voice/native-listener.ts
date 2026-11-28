// Speech in for the Android app. Android's WebView has no Web Speech API, so the app uses Android's own
// SpeechRecognizer through @capacitor-community/speech-recognition, behind the same PausableListener contract.
//
// How the plugin behaves (from its Android source): with partialResults on, start() resolves at once and every
// result, the final one included, arrives as a 'partialResults' event; nothing marks the last one as final, and
// errors such as "no speech" end recognition without any event. So this listener keeps the latest text, polls
// isListening(), and once recognition has stopped and gone quiet, delivers the latest text as final and restarts.
import type { PausableListener } from './listener';

export interface SpeechPlugin {
  available(): Promise<{ available: boolean }>;
  start(o: { language?: string; maxResults?: number; partialResults?: boolean; popup?: boolean }): Promise<unknown>;
  stop(): Promise<void>;
  isListening(): Promise<{ listening: boolean }>;
  requestPermissions(): Promise<{ speechRecognition: string }>;
  addListener(event: 'partialResults', cb: (d: { matches?: string[] }) => void): Promise<{ remove(): Promise<void> }>;
}

type Handlers = Parameters<PausableListener['start']>[0];

export interface NativeListenerOptions {
  /** Poll interval for isListening(), ms. */
  pollMs?: number;
  /** Quiet time after recognition stops before the latest text counts as final, ms. */
  settleMs?: number;
  now?: () => number;
  setInterval?: (fn: () => void, ms: number) => unknown;
  clearInterval?: (id: unknown) => void;
}

export function createNativeListener(plugin: SpeechPlugin, opts: NativeListenerOptions = {}): PausableListener {
  const pollMs = opts.pollMs ?? 400;
  const settleMs = opts.settleMs ?? 500;
  const now = opts.now ?? (() => Date.now());
  const every = opts.setInterval ?? ((fn, ms) => window.setInterval(fn, ms));
  const stopEvery = opts.clearInterval ?? ((id) => window.clearInterval(id as number));

  let handlers: Handlers | null = null;
  let wanted = false;
  let paused = false;
  let running = false;
  let latest = '';
  let lastEventAt = 0;
  let poll: unknown = null;
  let subscribed: Promise<unknown> | null = null;
  let permitted: Promise<boolean> | null = null;

  const subscribe = () => {
    subscribed ??= plugin.addListener('partialResults', (d) => {
      const text = String(d?.matches?.[0] ?? '').trim();
      if (!text) return;
      latest = text;
      lastEventAt = now();
      handlers?.onInterim?.(text);
    });
    return subscribed;
  };

  const askPermission = () => {
    permitted ??= plugin.requestPermissions().then((p) => p.speechRecognition === 'granted', () => false);
    return permitted;
  };

  async function begin() {
    if (!wanted || paused || running) return;
    if (!(await askPermission())) {
      wanted = false;
      handlers?.onError?.('not-allowed');
      return;
    }
    await subscribe();
    latest = '';
    lastEventAt = now();
    running = true;
    try {
      await plugin.start({ language: 'en-US', maxResults: 1, partialResults: true, popup: false });
    } catch (e) {
      running = false;
      handlers?.onError?.(String((e as Error)?.message ?? e));
    }
  }

  async function tick() {
    if (!running) return;
    let listening = true;
    try {
      listening = (await plugin.isListening()).listening;
    } catch {
      listening = false;
    }
    if (listening || now() - lastEventAt < settleMs) return;
    running = false;
    const text = latest;
    latest = '';
    if (text) handlers?.onFinal(text);
    if (wanted && !paused) void begin();
  }

  const startPolling = () => { poll ??= every(() => void tick(), pollMs); };
  const stopPolling = () => { if (poll !== null) stopEvery(poll); poll = null; };
  const halt = () => {
    running = false;
    latest = '';
    void plugin.stop().catch(() => undefined);
  };

  return {
    supported: true,
    get onDevice() { return false; },
    start(h) {
      handlers = h;
      wanted = true;
      startPolling();
      void begin();
    },
    stop() {
      wanted = false;
      stopPolling();
      halt();
    },
    pause() {
      paused = true;
      halt();
    },
    resume() {
      paused = false;
      void begin();
    },
  };
}
