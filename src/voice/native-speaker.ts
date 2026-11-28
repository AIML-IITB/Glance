// Speech out for the Android app: Android's own text-to-speech engine (on the device, offline, starts at once).
// Kokoro runs on the phone's CPU in the WebView and took about 10 s to say a 2-second sentence on the test
// emulator, too slow for a spoken conversation; the web app keeps Kokoro. Same contract as the Kokoro speaker:
// say() queues and resolves when spoken, cancel() stops everything, onSpeaking/onWord drive the UI.
import type { KokoroSpeaker } from './kokoro';

export interface TtsPlugin {
  speak(o: { text: string; lang?: string; rate?: number; queueStrategy?: number }): Promise<void>;
  stop(): Promise<void>;
  addListener(event: 'onRangeStart', cb: (i: { start: number; end: number; spokenWord: string }) => void): Promise<{ remove(): Promise<void> }>;
}

export function createNativeSpeaker(tts: TtsPlugin): KokoroSpeaker {
  const listeners = new Set<(s: boolean) => void>();
  const wordListeners = new Set<(text: string, charIndex: number) => void>();
  let speaking = false;
  const set = (s: boolean) => {
    if (speaking !== s) {
      speaking = s;
      listeners.forEach((l) => l(s));
    }
  };

  let speed = 1;
  let epoch = 0;
  let queue: Promise<void> = Promise.resolve();
  let current = ''; // text being spoken, for word events
  let subscribed: Promise<unknown> | null = null;
  const subscribe = () => {
    subscribed ??= tts.addListener('onRangeStart', (i) => {
      if (current) wordListeners.forEach((l) => l(current, i.start));
    }).catch(() => undefined);
    return subscribed;
  };

  async function speak(text: string, mine: number) {
    if (mine !== epoch) return;
    await subscribe();
    current = text;
    set(true);
    try {
      // QueueStrategy.Flush (0): this text replaces anything the engine was still saying.
      await tts.speak({ text, lang: 'en-US', rate: speed, queueStrategy: 0 });
    } catch {
      /* stopped or the engine failed: either way this text is over */
    } finally {
      if (mine === epoch) {
        current = '';
        set(false);
      }
    }
  }

  return {
    get speaking() { return speaking; },
    load: () => Promise.resolve(),
    get speed() { return speed; },
    set speed(s: number) { speed = s; },
    onSpeaking(cb) {
      listeners.add(cb);
      return () => { listeners.delete(cb); };
    },
    onWord(cb) {
      wordListeners.add(cb);
      return () => { wordListeners.delete(cb); };
    },
    say(text) {
      if (!text.trim()) return Promise.resolve();
      const mine = epoch;
      const run = queue.then(() => speak(text, mine));
      queue = run.catch(() => undefined);
      return run;
    },
    cancel() {
      epoch++;
      current = '';
      void tts.stop().catch(() => undefined);
      set(false);
    },
  };
}
