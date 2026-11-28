// Module-boundary interfaces so camera/scene, retrieval and voice/guide can be written in parallel.
import type { Chunk, Frame, GuideReply, Hit, LookReason, SceneMap, SceneUpdate, Step } from './types';

// ---------- Minimal model shape (tests use fakes; Firebase GenerativeModel satisfies it) ----------
export type ModelPart = string | { text: string } | { inlineData: { mimeType: string; data: string } };
export interface ModelLike {
  generateContent(request: string | ModelPart[]):
    Promise<{ response: { text(): string; inferenceSource?: string } }>;
}

// ---------- src/camera.ts (agent A) ----------
export interface Camera {
  /** Asks for the camera (rear-facing on phones) and shows it in the <video>. */
  start(video: HTMLVideoElement, opts?: { deviceId?: string }): Promise<void>;
  stop(): void;
  /** Grabs the current frame as JPEG, longest side <= maxSide (default 1280). */
  capture(maxSide?: number): Promise<Frame>;
  readonly active: boolean;
}

// ---------- src/scene/*.ts (agent A) — CLOUD (ONLY_IN_CLOUD) ----------
/** First look: frame + goal -> full Scene Map. */
export type FirstLookFn = (model: ModelLike, frame: Frame, goal: string) => Promise<SceneMap>;
/** Look again: frame + what to look for + compact summary of the current scene -> Scene Update. */
export type LookAgainFn = (
  model: ModelLike,
  frame: Frame,
  ctx: LookContext,
) => Promise<SceneUpdate>;
export interface LookContext {
  scene: SceneMap;
  currentStep: number;
  lookFor: string;
  question: string;
  /** Set when an earlier photo is sent again instead of a new one: how old it is and the step it was taken at. */
  reused?: { ageSec: number; takenAtStep: number };
}
/** Pure: applies an update, bumps version, keeps ids unique. */
export type MergeUpdateFn = (scene: SceneMap, update: SceneUpdate) => SceneMap;

// ---------- src/rag/*.ts (agent B) — DEVICE ----------
/** Pure: Scene Map -> self-contained chunks (one per step, part, fastener, hazard, plus one "device" chunk). */
export type ChunkSceneFn = (scene: SceneMap) => Chunk[];

export interface Embedder {
  readonly name: string;
  /** Loads the model if needed. onProgress gets 0..1 for downloads. */
  init(onProgress?: (p: number) => void): Promise<void>;
  embed(texts: string[], kind: 'query' | 'document'): Promise<number[][]>;
}

export interface Retriever {
  /** Replaces the index with these chunks (embeds those without an embedding). */
  index(chunks: Chunk[]): Promise<void>;
  search(query: string, k: number): Promise<Hit[]>;
  /** 'embeddings' or 'bm25' (fallback when the embedding model can't load). */
  readonly mode: 'embeddings' | 'bm25';
}

// ---------- src/voice/*.ts (agent C) — DEVICE ----------
export interface Listener {
  readonly supported: boolean;
  /** True when Chrome reports on-device recognition is in use. */
  readonly onDevice: boolean;
  start(handlers: { onFinal(text: string): void; onInterim?(text: string): void; onError?(e: string): void }): void;
  stop(): void;
}

/** Rejection message when the user skips a photo the session asked for. */
export const PHOTO_SKIPPED = 'Photo skipped';

export interface Speaker {
  say(text: string): Promise<void>;
  cancel(): void;
  readonly speaking: boolean;
}

// ---------- src/guide/*.ts (agent C) — DEVICE (PREFER_ON_DEVICE) ----------
export interface GuideInput {
  question: string;
  hits: Hit[];
  /** Always included, whatever retrieval returned. */
  currentStep: Step | null;
  totalSteps: number;
  device: string;
  goal: string;
  /** Last 2–3 exchanges, oldest first, for follow-ups like "and then?". */
  recent: { heard: string; said: string }[];
  /** The whole job in brief (steps, parts, hazards, the cloud's notes), so the device isn't limited to the top hits. */
  sheet?: string;
}

/** Nano (or the labelled cloud fallback) -> GuideReply. Must stay well under Nano's ~9k-token limit. */
export type GuideFn = (model: ModelLike, input: GuideInput) =>
  Promise<{ reply: GuideReply; source: 'on_device' | 'in_cloud' }>;

/** Pure, deterministic: should code take a new frame now? */
export type ShouldLookFn = (args: {
  reply: GuideReply;
  question: string;
  hits: Hit[];
  lowScoreThreshold: number;
}) => { look: boolean; reason?: LookReason };
