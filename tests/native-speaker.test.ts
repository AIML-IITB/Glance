import { describe, expect, it, vi } from 'vitest';
import { createNativeSpeaker, type TtsPlugin } from '../src/voice/native-speaker';

function fakeTts() {
  let onRange: ((i: { start: number; end: number; spokenWord: string }) => void) | null = null;
  const pending: (() => void)[] = [];
  const tts: TtsPlugin & Record<string, any> = {
    speak: vi.fn(() => new Promise<void>((r) => pending.push(r))),
    stop: vi.fn(async () => { pending.splice(0).forEach((r) => r()); }),
    addListener: vi.fn(async (_e: string, cb: any) => { onRange = cb; return { remove: async () => {} }; }),
  };
  return { tts, finish: () => pending.shift()?.(), word: (start: number) => onRange?.({ start, end: start + 3, spokenWord: 'x' }) };
}
const flush = () => new Promise((r) => setTimeout(r, 0));

describe('native speaker (Android text-to-speech)', () => {
  it('speaks in order, reports speaking and word positions, and resolves when done', async () => {
    const f = fakeTts();
    const s = createNativeSpeaker(f.tts);
    const states: boolean[] = []; const words: number[] = [];
    s.onSpeaking((v) => states.push(v));
    s.onWord((_t, i) => words.push(i));
    const a = s.say('Step one.'); const b = s.say('Step two.');
    await flush(); await flush();
    expect(f.tts.speak).toHaveBeenCalledTimes(1);
    expect(f.tts.speak).toHaveBeenLastCalledWith(expect.objectContaining({ text: 'Step one.', lang: 'en-US', rate: 1 }));
    f.word(5);
    expect(words).toEqual([5]);
    f.finish(); await a; await flush(); await flush();
    expect(f.tts.speak).toHaveBeenLastCalledWith(expect.objectContaining({ text: 'Step two.' }));
    f.finish(); await b;
    expect(states).toEqual([true, false, true, false]);
    expect(s.speaking).toBe(false);
  });

  it('cancel stops the engine and drops queued text', async () => {
    const f = fakeTts();
    const s = createNativeSpeaker(f.tts);
    const a = s.say('one'); const b = s.say('two');
    await flush(); await flush();
    s.cancel();
    await a; await b;
    expect(f.tts.stop).toHaveBeenCalled();
    expect(f.tts.speak).toHaveBeenCalledTimes(1); // "two" was never spoken
    expect(s.speaking).toBe(false);
  });

  it('cancel ends say() even when the engine never settles a stopped speak() (real Android plugin)', async () => {
    // @capacitor-community/text-to-speech: stop() clears its requests and never resolves or rejects their speak().
    const tts: TtsPlugin & Record<string, any> = {
      speak: vi.fn(() => new Promise<void>(() => {})),
      stop: vi.fn(async () => {}),
      addListener: vi.fn(async () => ({ remove: async () => {} })),
    };
    const s = createNativeSpeaker(tts);
    const intro = s.say('This is a laptop. Step one. Shut it down.');
    await flush(); await flush();
    s.cancel();
    const settled = await Promise.race([intro.then(() => 'resolved'), new Promise((r) => setTimeout(() => r('hung'), 50))]);
    expect(settled).toBe('resolved');
    expect(s.speaking).toBe(false);
    // The queue is not stuck: the next line is spoken.
    void s.say('Here is your answer.');
    await flush(); await flush();
    expect(tts.speak).toHaveBeenLastCalledWith(expect.objectContaining({ text: 'Here is your answer.' }));
  });

  it('uses the speed setting as the speech rate', async () => {
    const f = fakeTts();
    const s = createNativeSpeaker(f.tts);
    s.speed = 1.5;
    void s.say('faster');
    await flush(); await flush();
    expect(f.tts.speak).toHaveBeenLastCalledWith(expect.objectContaining({ rate: 1.5 }));
  });
});
