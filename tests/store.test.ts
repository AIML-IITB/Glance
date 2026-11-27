import { describe, expect, it, vi } from 'vitest';
import {
  clean, createDeviceStore, isSaved, latestEverywhere, removeEverywhere, RESUME_MAX_AGE_MS, saveEverywhere,
  type SavedSession, type SessionStore,
} from '../src/store';
import { createSession, type SessionDeps } from '../src/guide/session';
import { shouldLook } from '../src/guide/shouldLook';
import type { SceneMap } from '../src/types';
import scene from './fixtures/scene.json';

const S = scene as unknown as SceneMap;

const memKV = () => {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k), m };
};

const saved = (over: Partial<SavedSession> = {}): SavedSession => ({
  v: 1, id: 's1', goal: 'replace the SSD', scene: structuredClone(S), currentStep: 3,
  turns: [{ at: 1, heard: 'q', said: 'a', action: 'answer', source: 'on_device', chunkIds: [], ms: 5 }],
  looks: 2, startedAt: 1000, updatedAt: Date.now(), ...over,
});

const memStore = (name: 'device' | 'cloud', initial: SavedSession | null = null, fail = false): SessionStore & { data: SavedSession | null } => ({
  name,
  data: initial,
  async save(s) { if (fail) throw new Error('permission-denied'); this.data = s; },
  async latest() { if (fail) throw new Error('permission-denied'); return this.data; },
  async remove(id) { if (this.data?.id === id) this.data = null; },
});

describe('device store', () => {
  it('round-trips a session and strips undefined', async () => {
    const kv = memKV();
    const st = createDeviceStore(kv);
    const s = saved();
    (s.scene.parts[0] as any).box = undefined;
    await st.save(s);
    const back = await st.latest();
    expect(back).toEqual(clean(s));
    expect('box' in back!.scene.parts[0]).toBe(false);
  });

  it('ignores junk and removes only the matching id', async () => {
    const kv = memKV();
    const st = createDeviceStore(kv);
    kv.setItem('glance.session.latest', '{bad');
    expect(await st.latest()).toBeNull();
    await st.save(saved({ id: 'keep' }));
    await st.remove('other');
    expect((await st.latest())?.id).toBe('keep');
    await st.remove('keep');
    expect(await st.latest()).toBeNull();
  });

  it('never stores frames', async () => {
    const kv = memKV();
    await createDeviceStore(kv).save(saved());
    expect(kv.m.get('glance.session.latest')).not.toMatch(/base64|inlineData/);
  });
});

describe('isSaved', () => {
  it('checks the shape', () => {
    expect(isSaved(saved())).toBe(true);
    expect(isSaved({ ...saved(), v: 2 })).toBe(false);
    expect(isSaved({ ...saved(), turns: 'x' })).toBe(false);
    expect(isSaved(null)).toBe(false);
  });
});

describe('saveEverywhere / latestEverywhere', () => {
  it('a failing cloud store does not block the device store', async () => {
    const dev = memStore('device');
    const cloud = memStore('cloud', null, true);
    const r = await saveEverywhere([dev, cloud], saved());
    expect(r).toEqual({ device: true, cloud: false });
    expect(dev.data?.id).toBe('s1');
  });

  it('cloud is null when there is no cloud store', async () => {
    expect(await saveEverywhere([memStore('device')], saved())).toEqual({ device: true, cloud: null });
  });

  it('picks the newest fresh session with steps', async () => {
    const now = Date.now();
    const dev = memStore('device', saved({ id: 'old', updatedAt: now - 5000 }));
    const cloud = memStore('cloud', saved({ id: 'new', updatedAt: now - 1000 }));
    expect((await latestEverywhere([dev, cloud], now))?.id).toBe('new');
    const stale = memStore('device', saved({ updatedAt: now - RESUME_MAX_AGE_MS - 1 }));
    expect(await latestEverywhere([stale], now)).toBeNull();
    const noSteps = saved();
    noSteps.scene.steps = [];
    expect(await latestEverywhere([memStore('device', noSteps)], now)).toBeNull();
    expect(await latestEverywhere([memStore('cloud', null, true)], now)).toBeNull();
  });

  it('removeEverywhere clears every store', async () => {
    const a = memStore('device', saved());
    const b = memStore('cloud', saved());
    await removeEverywhere([a, b], 's1');
    expect(a.data).toBeNull();
    expect(b.data).toBeNull();
  });
});

describe('session.restore', () => {
  it('continues at the saved step without taking a photo', async () => {
    const said: string[] = [];
    const deps: SessionDeps = {
      camera: { start: async () => {}, stop: () => {}, active: false, capture: vi.fn() },
      firstLook: vi.fn(), lookAgain: vi.fn(), mergeUpdate: vi.fn(),
      chunkScene: vi.fn(() => []),
      retriever: { mode: 'bm25', index: vi.fn(async () => {}), search: vi.fn(async () => []) },
      guide: vi.fn(async () => ({ reply: { action: 'answer' as const, say: 'ok' }, source: 'on_device' as const })),
      shouldLook,
      sceneModel: { generateContent: vi.fn() } as any,
      guideModel: { generateContent: vi.fn() } as any,
      speaker: { speaking: false, cancel() {}, say: async (t: string) => { said.push(t); } },
      settings: { lowScoreThreshold: 0.25, maxLooks: 12 },
    };
    const session = createSession(deps);
    await session.restore(saved({ id: 'resume-me', currentStep: 3 }));
    expect(deps.camera.capture).not.toHaveBeenCalled();
    expect(deps.firstLook).not.toHaveBeenCalled();
    expect(deps.retriever.index).toHaveBeenCalledOnce();
    expect(session.state).toMatchObject({ id: 'resume-me', currentStep: 3, looks: 2 });
    expect(session.goal).toBe('replace the SSD');
    expect(session.state.turns).toHaveLength(2);
    expect(said.at(-1)).toMatch(new RegExp(`^Welcome back\\. You're on step 3 of ${S.steps.length}\\.`));
    await session.ask('next');
    expect(session.state.currentStep).toBe(4);
  });
});
