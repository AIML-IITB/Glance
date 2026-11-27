// Speech out: speechSynthesis. say() resolves when speech ends. Emits speaking changes so the session can mute the listener.
import type { Speaker } from '../contracts';

export interface EventSpeaker extends Speaker {
  /** Called with true when speech starts and false when it ends. Returns an unsubscribe function. */
  onSpeaking(cb: (speaking: boolean) => void): () => void;
  /** Called with the character index of each word as it is spoken (for lighting up subtitles). */
  onWord(cb: (text: string, charIndex: number) => void): () => void;
}

export function pickEnglishVoice<T extends { lang: string; localService?: boolean }>(voices: T[]): T | null {
  const en = voices.filter((v) => /^en([-_]|$)/i.test(v.lang));
  return (
    en.find((v) => /^en[-_]US$/i.test(v.lang) && v.localService) ??
    en.find((v) => /^en[-_]US$/i.test(v.lang)) ??
    en[0] ??
    null
  );
}

export function createSpeaker(): EventSpeaker {
  const synth: SpeechSynthesis | undefined = (globalThis as any).speechSynthesis;
  const listeners = new Set<(s: boolean) => void>();
  const wordListeners = new Set<(text: string, charIndex: number) => void>();
  let speaking = false;
  const set = (s: boolean) => {
    if (speaking !== s) {
      speaking = s;
      listeners.forEach((l) => l(s));
    }
  };

  return {
    get speaking() {
      return speaking;
    },
    onSpeaking(cb) {
      listeners.add(cb);
      return () => {
        listeners.delete(cb);
      };
    },
    onWord(cb) {
      wordListeners.add(cb);
      return () => {
        wordListeners.delete(cb);
      };
    },
    say(text) {
      const Utt = (globalThis as any).SpeechSynthesisUtterance;
      if (!synth || !Utt || !text.trim()) return Promise.resolve();
      return new Promise<void>((resolve) => {
        const u = new Utt(text) as SpeechSynthesisUtterance;
        u.lang = 'en-US';
        const v = pickEnglishVoice(synth.getVoices());
        if (v) u.voice = v;
        let done = false;
        const finish = () => {
          if (done) return;
          done = true;
          set(false);
          resolve();
        };
        u.onstart = () => {
          set(true);
          wordListeners.forEach((l) => l(text, 0));
        };
        u.onboundary = (e: SpeechSynthesisEvent) => {
          if (e.name === 'word') wordListeners.forEach((l) => l(text, e.charIndex));
        };
        u.onend = finish;
        u.onerror = finish;
        set(true);
        synth.speak(u);
      });
    },
    cancel() {
      try {
        synth?.cancel();
      } catch {
        /* ignore */
      }
      set(false);
    },
  };
}

/** Wires a speaker to a pausable listener: mute while speaking. */
export function muteListenerWhileSpeaking(speaker: EventSpeaker, listener: { pause(): void; resume(): void }) {
  return speaker.onSpeaking((s) => (s ? listener.pause() : listener.resume()));
}
