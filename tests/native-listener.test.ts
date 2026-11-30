import { describe, expect, it, vi } from 'vitest';
import { createNativeListener, type SpeechPlugin } from '../src/voice/native-listener';

/** Fake plugin + manual clock/timer, driven step by step. */
function setup(opts: { permission?: string } = {}) {
  let t = 0;
  let tick: (() => void) | null = null;
  let listening = false;
  let onPartial: ((d: { matches?: string[] }) => void) | null = null;
  const plugin: SpeechPlugin & Record<string, any> = {
    available: vi.fn(async () => ({ available: true })),
    start: vi.fn(async () => { listening = true; }),
    stop: vi.fn(async () => { listening = false; }),
    isListening: vi.fn(async () => ({ listening })),
    requestPermissions: vi.fn(async () => ({ speechRecognition: opts.permission ?? 'granted' })),
    addListener: vi.fn(async (_e: string, cb: any) => { onPartial = cb; return { remove: async () => {} }; }),
  };
  const l = createNativeListener(plugin, { pollMs: 100, settleMs: 300, now: () => t, setInterval: (fn) => { tick = fn; return 1; }, clearInterval: () => { tick = null; } });
  const flush = () => new Promise((r) => setTimeout(r, 0));
  return {
    plugin, l,
    say: (text: string) => { t += 50; onPartial?.({ matches: [text] }); },
    endSpeech: () => { listening = false; },
    advance: async (ms: number) => { t += ms; tick?.(); await flush(); await flush(); },
    flush,
  };
}

describe('native listener (Android speech recogniser)', () => {
  it('streams interim text, then delivers the last text as final once recognition stops and goes quiet, and restarts', async () => {
    const s = setup();
    const onFinal = vi.fn(); const onInterim = vi.fn();
    s.l.start({ onFinal, onInterim });
    await s.flush(); await s.flush();
    expect(s.plugin.start).toHaveBeenCalledWith(expect.objectContaining({ partialResults: true, popup: false, language: 'en-US' }));
    s.say('where is'); s.say('where is the fan');
    expect(onInterim).toHaveBeenLastCalledWith('where is the fan');
    s.endSpeech();
    await s.advance(100); // still inside the settle window
    expect(onFinal).not.toHaveBeenCalled();
    await s.advance(400);
    expect(onFinal).toHaveBeenCalledWith('where is the fan');
    expect(s.plugin.start).toHaveBeenCalledTimes(2); // listening again
  });

  it('silence (an error with no events) just restarts, with no final', async () => {
    const s = setup();
    const onFinal = vi.fn();
    s.l.start({ onFinal });
    await s.flush(); await s.flush();
    s.endSpeech();
    await s.advance(500);
    expect(onFinal).not.toHaveBeenCalled();
    expect(s.plugin.start).toHaveBeenCalledTimes(2);
  });

  it('pause stops the recogniser and resume starts it again; stop ends the loop', async () => {
    const s = setup();
    s.l.start({ onFinal: vi.fn() });
    await s.flush(); await s.flush();
    s.l.pause();
    expect(s.plugin.stop).toHaveBeenCalled();
    await s.advance(500);
    expect(s.plugin.start).toHaveBeenCalledTimes(1); // no restart while paused
    s.l.resume();
    await s.flush(); await s.flush();
    expect(s.plugin.start).toHaveBeenCalledTimes(2);
    s.l.stop();
    await s.advance(500);
    expect(s.plugin.start).toHaveBeenCalledTimes(2);
  });

  // Turn changes on the phone: Glance starts speaking (pause), stops (resume), the user confirms (resume) or opens the
  // camera (pause, resume), often within a few milliseconds of each other.
  it('a pause while the recogniser is still starting keeps it off (it must not hear Glance)', async () => {
    const s = setup();
    s.l.start({ onFinal: vi.fn() });
    s.l.pause(); // before the permission check has finished
    await s.flush(); await s.flush(); await s.flush();
    await s.advance(500);
    expect(s.plugin.start).not.toHaveBeenCalled();
    s.l.resume();
    await s.flush(); await s.flush(); await s.flush();
    expect(s.plugin.start).toHaveBeenCalledTimes(1);
  });

  it('two resumes in a row start the recogniser once (a second start makes Android answer "busy")', async () => {
    const s = setup();
    s.l.start({ onFinal: vi.fn() });
    await s.flush(); await s.flush();
    s.l.pause();
    s.l.resume();
    s.l.resume();
    await s.flush(); await s.flush(); await s.flush();
    expect(s.plugin.start).toHaveBeenCalledTimes(2); // the first start, then one more
  });

  it('a failed start ("busy") is retried, so the microphone does not stay dead', async () => {
    const s = setup();
    const onFinal = vi.fn();
    (s.plugin.start as ReturnType<typeof vi.fn>).mockImplementationOnce(async () => { throw new Error('Recognizer busy'); });
    s.l.start({ onFinal });
    await s.flush(); await s.flush(); await s.flush();
    await s.advance(1500);
    await s.flush();
    expect(s.plugin.start).toHaveBeenCalledTimes(2);
    s.say('where is the fan');
    s.endSpeech();
    await s.advance(500);
    expect(onFinal).toHaveBeenCalledWith('where is the fan');
  });

  it('reports not-allowed when the microphone permission is refused', async () => {
    const s = setup({ permission: 'denied' });
    const onError = vi.fn();
    s.l.start({ onFinal: vi.fn(), onError });
    await s.flush(); await s.flush();
    expect(onError).toHaveBeenCalledWith('not-allowed');
    expect(s.plugin.start).not.toHaveBeenCalled();
  });
});
