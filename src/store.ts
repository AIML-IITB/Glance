// Saved sessions, so a repair can be resumed later. Text only: the scene notes, the current step and the
// conversation. Frames are never saved. Two stores: this browser (instant, offline) and Firestore under the
// user's anonymous uid (when sign-in and the security rules allow it). The newest copy wins on load.
import { collection, doc, getDocs, limit, orderBy, query, setDoc, deleteDoc, type Firestore } from 'firebase/firestore';
import type { SceneMap, Turn } from './types';

export interface SavedSession {
  v: 1;
  id: string;
  goal: string;
  scene: SceneMap;
  currentStep: number;
  turns: Turn[];
  looks: number;
  startedAt: number;
  updatedAt: number;
}

export interface SessionStore {
  readonly name: 'device' | 'cloud';
  save(s: SavedSession): Promise<void>;
  latest(): Promise<SavedSession | null>;
  remove(id: string): Promise<void>;
}

/** Sessions older than this are not offered for resume. */
export const RESUME_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const KEY = 'glance.session.latest';

/** Strips undefined (Firestore rejects it) and anything non-JSON, and checks the shape on the way back in. */
export function clean(s: SavedSession): SavedSession {
  return JSON.parse(JSON.stringify(s));
}

export function isSaved(v: unknown): v is SavedSession {
  const o = v as SavedSession;
  return !!o && o.v === 1 && typeof o.id === 'string' && typeof o.goal === 'string' && !!o.scene &&
    Array.isArray(o.scene.steps) && Array.isArray(o.turns) && typeof o.currentStep === 'number' && typeof o.updatedAt === 'number';
}

type KV = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

export function createDeviceStore(kv: KV | undefined = globalThis.localStorage): SessionStore {
  return {
    name: 'device',
    async save(s) {
      kv?.setItem(KEY, JSON.stringify(clean(s)));
    },
    async latest() {
      try {
        const v = JSON.parse(kv?.getItem(KEY) ?? 'null');
        return isSaved(v) ? v : null;
      } catch {
        return null;
      }
    },
    async remove(id) {
      const cur = await this.latest();
      if (cur?.id === id) kv?.removeItem(KEY);
    },
  };
}

const withTimeout = <T>(p: Promise<T>, ms: number) =>
  Promise.race([p, new Promise<T>((_, rej) => setTimeout(() => rej(new Error('timed out')), ms))]);

/** users/{uid}/sessions/{id}. Needs anonymous sign-in and the rules in firestore.rules. */
export function createCloudStore(db: Firestore, uid: string): SessionStore {
  const col = collection(db, 'users', uid, 'sessions');
  return {
    name: 'cloud',
    // A write never resolves while offline, so give up after a few seconds (the device copy is already saved).
    save: (s) => withTimeout(setDoc(doc(col, s.id), clean(s)), 6000),
    async latest() {
      const snap = await withTimeout(getDocs(query(col, orderBy('updatedAt', 'desc'), limit(1))), 6000);
      const v = snap.docs[0]?.data();
      return isSaved(v) ? v : null;
    },
    remove: (id) => withTimeout(deleteDoc(doc(col, id)), 6000),
  };
}

export interface SaveResult { device: boolean; cloud: boolean | null }

/** Saves to every store; a failing store never blocks the others. cloud is null when there is no cloud store. */
export async function saveEverywhere(stores: SessionStore[], s: SavedSession): Promise<SaveResult> {
  const res: SaveResult = { device: false, cloud: null };
  await Promise.all(stores.map(async (st) => {
    let ok = true;
    try {
      await st.save(s);
    } catch (e) {
      ok = false;
      console.warn(`Glance: saving to ${st.name} failed`, e);
    }
    if (st.name === 'device') res.device = ok;
    else res.cloud = ok;
  }));
  return res;
}

/** The newest resumable session across all stores, or null. */
export async function latestEverywhere(stores: SessionStore[], now = Date.now()): Promise<SavedSession | null> {
  const found = await Promise.all(stores.map((st) => st.latest().catch(() => null)));
  const fresh = found.filter((s): s is SavedSession => !!s && now - s.updatedAt < RESUME_MAX_AGE_MS && s.scene.steps.length > 0);
  return fresh.sort((a, b) => b.updatedAt - a.updatedAt)[0] ?? null;
}

export async function removeEverywhere(stores: SessionStore[], id: string) {
  await Promise.all(stores.map((st) => st.remove(id).catch(() => undefined)));
}
