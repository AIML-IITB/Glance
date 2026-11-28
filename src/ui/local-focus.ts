// Highlight the part an ON-DEVICE answer is about, without asking the cloud. Ported from Apratim's branch
// (focusIds in src/ui/render.ts on origin/apratim): the boxes come from the parts already found on the photo
// (findParts on the loading screen, plus parts the cloud highlighted later), and the part is picked by matching
// words: first the part the user named ("where is the charging port?" -> "USB-C charging port"), then the part
// Glance's answer names ("pull the safety pin" -> "safety pin").
// Apratim's last fallbacks (the current step's parts, Nano's top note) are left out on purpose: on this talk screen
// the photo replaces the step card, so highlighting after every answer would keep hiding the step.
import { tokenize } from '../rag/bm25';
import type { Focus, Frame } from '../types';

/** The photo the marks were found on, and the marks. Kept in memory only, like every frame. */
export interface PhotoMarks { frame: Frame; marks: Focus[] }

/** Words that name too many things to pick a part on their own ("the screw", "that cable"). */
const VAGUE = new Set(['part', 'thing', 'one', 'piece', 'phone', 'laptop', 'device', 'side', 'top', 'bottom', 'left', 'right',
  'screw', 'cable', 'port', 'button', 'light', 'cover', 'panel', 'front', 'back', 'small', 'big', 'little', 'main']);

/** The mark the text names best, or null. A vague word alone isn't enough, and a tie picks nothing. */
export function namedMark(marks: Focus[], text: string): Focus | null {
  const q = new Set(tokenize(text));
  if (!q.size) return null;
  let best: Focus | null = null;
  let bestScore = 0;
  let bestFit = 0;
  let tie = false;
  for (const m of marks) {
    const words = new Set(tokenize(m.label));
    const shared = [...words].filter((w) => q.has(w));
    const score = shared.filter((w) => !VAGUE.has(w)).length * 2 + shared.filter((w) => VAGUE.has(w)).length;
    // Same score: the label with fewer extra words fits better ("safety pin" -> "Safety pin", not "Safety pin and seal").
    const fit = words.size ? shared.length / words.size : 0;
    if (score > bestScore || (score === bestScore && score > 0 && fit > bestFit)) { best = m; bestScore = score; bestFit = fit; tie = false; }
    else if (score === bestScore && score > 0 && fit === bestFit) tie = true;
  }
  return best && bestScore >= 2 && !tie ? best : null;
}

/** The part an on-device answer is about: the one the user named, else the one the answer names. */
export function localFocus(marks: Focus[], heard: string, said: string): Focus | null {
  return namedMark(marks, heard) ?? namedMark(marks, said);
}

/**
 * Adds marks the cloud found to what we know about a photo. Same photo: new labels are added (a newer box for the
 * same label replaces the old one). A different photo: its marks replace the old ones, since boxes only fit the
 * photo they were found on.
 */
export function rememberMarks(known: PhotoMarks | null, frame: Frame, marks: Focus[]): PhotoMarks {
  if (!known || known.frame !== frame) return { frame, marks: [...marks] };
  const byLabel = new Map(known.marks.map((m) => [m.label.toLowerCase(), m]));
  for (const m of marks) byLabel.set(m.label.toLowerCase(), m);
  return { frame, marks: [...byLabel.values()] };
}
