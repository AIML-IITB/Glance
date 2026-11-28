// Speech out: Kokoro (82M) running on this device through Transformers.js. The spoken text never leaves the device.
// Same contract as the Web Speech speaker: say() queues and resolves when that text has been spoken,
// cancel() stops everything, onSpeaking/onWord drive the UI (bars, karaoke subtitles).
import { KokoroTTS } from 'kokoro-js';
import type { EventSpeaker } from './speaker';
import { webGpuUsable } from '../gpu';
import { splitSentences, wordTimes } from './timing';

const MODEL = 'onnx-community/Kokoro-82M-v1.0-ONNX';
const VOICE = 'af_heart';

export interface KokoroSpeaker extends EventSpeaker {
  /** Download and load the voice model. Called at startup; say() waits for it. */
  load(): Promise<void>;
  /** Speaking speed, 1 = normal. Applies from the next sentence. */
  speed: number;
}

export function createKokoroSpeaker(): KokoroSpeaker {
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
  let model: Promise<KokoroTTS> | null = null;
  const load = () => {
    model ??= (async () => {
      const wasm = () => KokoroTTS.from_pretrained(MODEL, { dtype: 'q8', device: 'wasm' });
      if (!(await webGpuUsable())) return wasm();
      try {
        return await KokoroTTS.from_pretrained(MODEL, { dtype: 'fp32', device: 'webgpu' });
      } catch (e) {
        console.warn('Glance: Kokoro on WebGPU failed, using WASM', e);
        return wasm();
      }
    })();
    return model;
  };

  let audio: AudioContext | null = null;
  // Browsers may only let audio start inside a tap or key press, so every gesture (re)unlocks it.
  const unlock = () => {
    if (!audio) {
      audio = new AudioContext();
      const src = audio.createBufferSource();
      src.buffer = audio.createBuffer(1, 1, 22050);
      src.connect(audio.destination);
      src.start();
    }
    if (audio.state !== 'running') void audio.resume();
  };
  window.addEventListener('pointerdown', unlock, true);
  window.addEventListener('keydown', unlock, true);
  let source: AudioBufferSourceNode | null = null;
  let timers: number[] = [];
  // Bumped by cancel(): queued and playing speech from before it is dropped.
  let epoch = 0;
  let queue: Promise<void> = Promise.resolve();

  // Ends the sentence that is playing or waiting for audio to start; cancel() calls it.
  let endCurrent: (() => void) | null = null;

  function play(samples: Float32Array, rate: number, text: string, base: number, sentence: string, mine: number): Promise<void> {
    audio ??= new AudioContext();
    const ctx = audio;
    // Audio can't start until the page has had a tap or key press. Waiting forever would hang this say() and
    // everything queued behind it (the session's intro blocks its questions), so give up after a moment.
    const started = Promise.race([ctx.resume(), new Promise<void>((r) => window.setTimeout(r, 1500))]);
    return started.then(() => new Promise<void>((resolve) => {
      if (mine !== epoch || ctx.state !== 'running') return resolve(); // cancelled meanwhile, or audio still locked
      endCurrent = resolve;
      const buf = ctx.createBuffer(1, samples.length, rate);
      buf.getChannelData(0).set(samples);
      const src = ctx.createBufferSource();
      src.buffer = buf;
      src.connect(ctx.destination);
      src.onended = () => {
        if (source === src) source = null;
        if (endCurrent === resolve) endCurrent = null;
        resolve();
      };
      source = src;
      src.start();
      const ms = buf.duration * 1000;
      timers = wordTimes(sentence).map((w) => window.setTimeout(() => wordListeners.forEach((l) => l(text, base + w.at)), w.frac * ms));
    }));
  }

  async function speak(text: string, mine: number) {
    const tts = await load();
    const parts = splitSentences(text);
    if (mine !== epoch || !parts.length) return;
    set(true);
    try {
      // Generate the next sentence while this one plays.
      let next = tts.generate(parts[0].text, { voice: VOICE, speed });
      for (let i = 0; i < parts.length; i++) {
        const out = await next;
        if (mine !== epoch) return;
        if (i + 1 < parts.length) next = tts.generate(parts[i + 1].text, { voice: VOICE, speed });
        await play(out.audio, out.sampling_rate, text, parts[i].at, parts[i].text, mine);
        if (mine !== epoch) return;
      }
    } finally {
      if (mine === epoch) set(false);
    }
  }

  return {
    get speaking() {
      return speaking;
    },
    load: () => load().then(() => undefined),
    get speed() {
      return speed;
    },
    set speed(s: number) {
      speed = s;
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
      if (!text.trim()) return Promise.resolve();
      const mine = epoch;
      const run = queue.then(() => speak(text, mine));
      queue = run.catch((e) => console.error('Glance: Kokoro speech failed', e));
      return run;
    },
    cancel() {
      epoch++;
      timers.forEach((t) => window.clearTimeout(t));
      timers = [];
      source?.stop();
      source = null;
      endCurrent?.();
      endCurrent = null;
      set(false);
    },
  };
}
