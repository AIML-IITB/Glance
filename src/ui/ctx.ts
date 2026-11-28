// Shared state and services for the UI screens.
import type { ZoomCamera } from '../camera';
import type { PhotoMarks } from './local-focus';
import type { GlanceSession } from '../guide/session';
import type { Focus, Frame } from '../types';
import type { PausableListener } from '../voice/listener';
import type { KokoroSpeaker } from '../voice/kokoro';

/** Who is talking: decides the screen tint. */
export type Who = 'user' | 'device' | 'cloud';

export const TINT: Record<Who, { color: string; label: string }> = {
  user: { color: 'var(--you)', label: 'You' },
  device: { color: 'var(--device)', label: 'On device' },
  cloud: { color: 'var(--cloud)', label: 'Cloud' },
};

/** What the models are doing right now (drives the thinking indicator). */
export type Phase = 'idle' | 'search' | 'guide' | 'look';

/** Small event hub between the model wrappers and the UI. */
export class Bus {
  private phaseL = new Set<(p: Phase) => void>();
  /** Who will speak next: set when a model answers. */
  aiWho: Who = 'device';
  phase: Phase = 'idle';
  setPhase(p: Phase) {
    this.phase = p;
    this.phaseL.forEach((l) => l(p));
  }
  onPhase(cb: (p: Phase) => void): () => void {
    this.phaseL.add(cb);
    return () => this.phaseL.delete(cb);
  }
}

/**
 * Frames live in memory only (never stored): `pending` is handed to the next look,
 * `last` is shown on screen (the photo the cloud looked at).
 */
export class Frames {
  pending: Frame | null = null;
  last: Frame | null = null;
  give(f: Frame) {
    this.pending = f;
    this.last = f;
  }
  take(): Frame | null {
    const f = this.pending;
    this.pending = null;
    return f;
  }
  clear() {
    this.pending = null;
    this.last = null;
  }
}

export interface Ctx {
  root: HTMLElement;
  speaker: KokoroSpeaker;
  listener: PausableListener;
  /** The device camera (live preview + capture). */
  camera: ZoomCamera;
  frames: Frames;
  bus: Bus;
  maxLooks: number;
  /** Starts the on-device model download; must run inside a user gesture. */
  initNano(): void;
  /** Loads the on-device pieces (embedding model). Resolves even if they fall back. */
  prepareDevice(): Promise<void>;
  /** Names and boxes the visible parts of a photo (one cloud call, before the goal is known). */
  findParts(frame: Frame): Promise<Focus[]>;
  /** Part boxes known for a photo (found on the loading screen, added to by cloud highlights). Memory only. */
  photoMarks: PhotoMarks | null;
  /** A fresh session (used at the start and on "start over"). */
  newSession(): GlanceSession;
}
