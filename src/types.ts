// Shared contracts for Glance. Every module builds against these types.
// The cloud model LOOKS (a camera frame -> Scene Map / Scene Update). The on-device model TALKS (every turn).
// Frames are sent only when the user starts, sends a photo, or takes one Glance asked for; they are never stored.
// Only the latest frame is kept in memory (to re-send it, and to show it with boxes on the talk screen).

// ---------- Scene Map (made in the cloud from one frame + the user's goal) ----------

export interface Part {
  /** "p1", "p2", … unique within a scene. */
  id: string;
  /** Plain name, e.g. "M.2 SSD", "Battery connector". */
  name: string;
  /** Where it is in the frame, in words: "lower right, under the black tape". */
  where: string;
  /** What it does, one line. */
  purpose: string;
  /** Optional: where it is in the photo it was seen in, [ymin, xmin, ymax, xmax], each 0..1000. Parsed if the model
   * gives it; the schemas don't ask for it (boxes come from findParts, highlights and the locate call). */
  box?: Box;
  /** When the photo shows several similar items (see Choice): the id of the one this part belongs to ("c2"). */
  of?: string;
}

/** Bounding box in Gemini's convention: [ymin, xmin, ymax, xmax], normalised to 0..1000. */
export type Box = [number, number, number, number];

export interface Fastener {
  /** "f1", "f2", … */
  id: string;
  /** e.g. "Phillips #0 screw", "Torx T5 screw", "plastic clip", "ribbon cable latch". */
  type: string;
  /** e.g. "M2 x 3mm", if it can tell. */
  size?: string;
  where: string;
  count: number;
  /** Part it holds, if any. */
  partId?: string;
  /** Where it is in the photo it was seen in: [ymin, xmin, ymax, xmax], each 0..1000. */
  box?: Box;
}

/** What kind of task a step (or a spoken answer) is; the UI shows one icon per kind. */
export type StepKind = 'action' | 'location' | 'inspection' | 'testing';

export interface Step {
  /** 1-based. */
  n: number;
  /** One spoken-length instruction. */
  instruction: string;
  partIds: string[];
  fastenerIds: string[];
  warning?: string;
  /** How the user can tell this step is finished. */
  doneWhen: string;
  /** inspection = look at or check something, action = do something by hand, testing = try it to confirm it works,
   * location = find something (guide replies). */
  kind?: StepKind;
}

export interface SceneMap {
  id: string;
  /** The user's goal as they said it. */
  goal: string;
  /** What the model thinks the object is, e.g. "Lenovo ThinkPad-style 14-inch laptop, bottom panel up". */
  device: string;
  /** Spoken opening: what the cloud sees and the plan in brief. */
  summary?: string;
  parts: Part[];
  fasteners: Fastener[];
  steps: Step[];
  /** Safety hazards for this job. */
  hazards: string[];
  /** Things the model could not identify with confidence; Glance asks for a closer look instead of guessing. */
  unsure: string[];
  /** The cloud teaching the device: likely questions with answers, searched by the on-device guide. */
  notes?: Note[];
  /**
   * The photo shows several similar items the user could mean (two extinguishers): one plan per item, written in
   * the first look, so the device can switch when the user says which one, without asking the cloud.
   */
  choices?: Choice[];
  /** Id of the choice the steps are for (the cloud's best guess until the user says). */
  chosen?: string;
  /** True once the user has said which item they are using. */
  chosenByUser?: boolean;
  /** Incremented on every merged Scene Update. */
  version: number;
  createdAt: number;
}

/** One of several similar items in the photo, with its own plan. */
export interface Choice {
  /** "c1", "c2", ... */
  id: string;
  /** What the user would call it: "CO2 extinguisher". */
  label: string;
  /** How to tell it apart, in words: "the black one on the right, with a horn". */
  tell: string;
  /** Other words the user might use for it: "carbon dioxide", "black one", "right one". */
  aliases: string[];
  /** The item, as specifically as the cloud can tell. */
  device: string;
  steps: Step[];
  /** Notes about this item only. */
  notes?: Note[];
}

/** Returned by a "look again": changes to merge into the current Scene Map. */
export interface SceneUpdate {
  /** Direct answer to the look_for question, one or two spoken sentences. */
  answer: string;
  /** More notes the new photo lets the cloud answer. */
  notes?: Note[];
  addParts: Part[];
  /** Parts whose name/where/purpose changed (matched by id). */
  updateParts: Part[];
  addFasteners: Fastener[];
  /** If set, steps from this number onward are replaced by `steps`. Otherwise `steps` are appended. */
  replaceStepsFrom?: number;
  steps: Step[];
  /** The step the user appears to be on now, if the frame shows it. */
  currentStep?: number;
  /** Things still unclear after this look. */
  unsure: string[];
  /** The parts the answer is about, boxed on the frame that was sent (0..1000, Gemini box_2d order). */
  highlights?: Focus[];
  /** For a reused (earlier) photo: it can't answer this, so a new photo is needed, of `newPhotoOf`. */
  needNewPhoto?: boolean;
  newPhotoOf?: string;
  /** Ids of parts/fasteners the answer is about (optional; the UI uses `highlights`). */
  focus?: string[];
  /** Optional: set only when a new photo shows the item is not what the first look thought. */
  device?: string;
}

export interface Focus {
  label: string;
  /** The part, fastener or choice this box belongs to ("p3", "f1", "c2"), when known. */
  id?: string;
  /** [ymin, xmin, ymax, xmax], each 0..1000 relative to the frame. */
  box: [number, number, number, number];
}

// ---------- Retrieval (device) ----------

/** A likely question and its answer, written ahead by the cloud for the on-device guide. */
export interface Note {
  q: string;
  a: string;
}

export type ChunkKind = 'step' | 'part' | 'fastener' | 'hazard' | 'device' | 'note';

export interface Chunk {
  /** Stable id, e.g. "step:3", "part:p2", "fastener:f1", "hazard:0", "device". */
  id: string;
  kind: ChunkKind;
  /** Id of the source item (step number as string, part id, …). */
  ref: string;
  /** Self-contained text: a chunk must make sense on its own (include names, not just ids). */
  text: string;
  embedding?: number[];
}

export interface Hit {
  chunk: Chunk;
  /** Higher = more relevant. Cosine similarity for embeddings, normalised 0..1 for BM25. */
  score: number;
}

// ---------- Guide (device, Gemini Nano) ----------

export type GuideAction = 'answer' | 'need_look' | 'step_done';

export interface GuideReply {
  action: GuideAction;
  /** What Glance says aloud. For need_look, a short holding line: "Let me take a look." */
  say: string;
  /** For need_look: what the cloud should look for, e.g. "which connector the user is touching". */
  look_for?: string;
  /** What kind of answer this is (shown as an icon). */
  kind?: StepKind;
  /** A photo of this thing would make the answer surer; Glance offers it, never requires it. */
  photo_hint?: string;
}

/** Why code decided to take a new frame. */
export type LookReason = 'start' | 'model_asked' | 'user_asked' | 'step_done' | 'low_score' | 'manual' | 'location';

export interface Turn {
  at: number;
  /** What the user said (or typed). */
  heard: string;
  /** What Glance said. */
  said: string;
  action: GuideAction;
  /** 'on_device' | 'in_cloud' from the AI Logic response; 'rules' if no model was used. */
  source: 'on_device' | 'in_cloud' | 'rules';
  chunkIds: string[];
  /** Set if this turn triggered a look. */
  /** reusedPhoto: the cloud answered from an earlier photo instead of a new one. */
  look?: { reason: LookReason; ms: number; ok: boolean; reusedPhoto?: boolean };
  ms: number;
  /** Step the user was on when this turn happened (1-based). */
  step?: number;
  /** Kind of answer, for the icon. */
  kind?: StepKind;
  /** Parts the cloud boxed on the frame it looked at, if any. */
  highlights?: Focus[];
  /** Parts picked on the device (no cloud call) from the boxes already known on the last photo. */
  localMarks?: Focus[];
  /** A photo Glance offered after this turn (what to photograph). The user may take it or carry on. */
  photoHint?: string;
  /** What the offered photo is checked for, when more specific than photoHint ("done": is the finished step done). */
  photoAsk?: { lookFor: string; question: string };
}

export interface Session {
  id: string;
  scene: SceneMap | null;
  /** 1-based current step. */
  currentStep: number;
  turns: Turn[];
  /** Number of cloud looks so far (first look included). */
  looks: number;
  startedAt: number;
  /** While the session waits for a photo: what it wants a photo of. */
  photoOf?: string;
}

export interface Frame {
  /** Base64 JPEG without the data: prefix. */
  base64: string;
  mimeType: 'image/jpeg';
  width: number;
  height: number;
}
