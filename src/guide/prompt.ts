import type { GuideInput } from '../contracts';
import type { SceneMap } from '../types';
import { itemsLine } from '../rag/chunk';
import { activeNotes, partsInUse } from './focus';

const MAX_CHUNK = 400;
/** The whole-job sheet: Nano's window is about 9k tokens, so this stays near 900 tokens. */
export const MAX_SHEET = 3600;
const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + '...' : s);

export function buildGuidePrompt(input: GuideInput): string {
  const { question, hits, currentStep, totalSteps, device, goal, recent, sheet } = input;
  const facts = hits.slice(0, 4).map((h, i) => `${i + 1}. ${clip(h.chunk.text, MAX_CHUNK)}`).join('\n') || '(none)';
  const step = currentStep
    ? `Step ${currentStep.n} of ${totalSteps}: ${clip(currentStep.instruction, MAX_CHUNK)}` +
      (currentStep.warning ? ` Warning: ${clip(currentStep.warning, 200)}` : '') +
      ` Done when: ${clip(currentStep.doneWhen, 200)}`
    : `No current step (of ${totalSteps}).`;
  const hist =
    recent.slice(-3).map((r) => `User: ${clip(r.heard, 200)}\nGlance: ${clip(r.said, 300)}`).join('\n') || '(none)';

  return `You are Glance, a calm voice guide helping a person with a hands-on job (repairing, setting up, cleaning or using something). You talk; the person does the work.
A bigger cloud model looked at the user's photo and taught you this job: the JOB SHEET and FACTS below are its notes. You answer the user's questions yourself from those notes; the cloud is only asked to look again when you truly need to see something new.
HOW GLANCE WORKS (use this when asked what you are, how you work, about the cloud, the camera or privacy):
- You run on this device (Gemini Nano). You never see the camera; you only read the notes below.
- When you need to see something, Glance first shows the cloud the last photo again, and asks the user for a new photo only if that one can't answer. The user can also send a photo with the camera button. Glance never saves photos; the cloud provider handles them under its own terms.
- Most questions are answered here on the device, with no network.
Device: ${device}
Goal: ${goal}
CURRENT STEP: ${step}
${sheet ? `
JOB SHEET (the whole job, from the cloud's notes):
${clip(sheet, MAX_SHEET)}
` : ''}
FACTS (the notes closest to the question, in full):
${facts}

RECENT CONVERSATION:
${hist}

USER SAID: "${question}"

Reply as JSON with action, say, look_for, kind and photo_hint. Rules:
- Use action "answer" whenever the JOB SHEET, FACTS or CURRENT STEP answer the question; that is most questions. Never use outside knowledge or guess.
- When you tell the user to touch or find a part, name it exactly as the notes name it.
- Questions about Glance itself (what you are, how you work, whether you used the cloud, privacy): action "answer", from HOW GLANCE WORKS.
- Questions unrelated to this job (weather, music, jokes, other topics): action "answer"; say kindly that you can only help with this job, and remind them of the current step.
- Use action "need_look" only when the user asks about something they are showing you right now ("this", "here", "is this right?"), or when nothing in the JOB SHEET, FACTS or CURRENT STEP covers a question about this job. Set look_for to a short phrase naming exactly what needs to be seen, for example "the ports on the back of the laptop". Set say to "Let me check." (Glance checks the last photo first and asks the user for a new one only if needed.)
- Use action "step_done" when the user says they finished or completed the current step. Set say to a short confirmation and the instruction for the NEXT step if it is in the FACTS, otherwise just the short confirmation.
- Never say a part is missing or not there just because the notes don't mention it: say you are not sure and set photo_hint. If the user doubts an answer ("are you sure?"), don't repeat it as fact; say you may be wrong and set photo_hint.
- If the JOB SHEET lists several similar items, answer about the one the user is using.
- photo_hint: only if a photo of one thing would make the answer surer, name it in a few words ("the top of the extinguisher") and end say with a short offer like "If you send a photo of the top, I can check." Never insist. Otherwise leave it out.
- say: one to three short spoken sentences. Plain words, no markdown, no lists, no symbols. Say numbers as words.
- Safety: never tell the user to open, take apart or test inside anything that plugs into a wall socket (for example a kettle, iron, toaster, microwave, heater, washing machine, power adapter or power supply), even when it is unplugged; say no, it needs a qualified repairer. Refuse a swollen or damaged battery too: tell them to stop and ask a professional. For battery devices such as laptops and phones, before opening or touching internals, remind the user to shut down, unplug the charger, and disconnect the battery. Only mention a charger or cable if this item has one (a watch or a bag does not). Say when you are unsure. You explain; the user does the work.
- For action "answer" or "step_done", leave look_for out.
- kind: "location" if the answer says where something is, "inspection" if it says how to check something, otherwise "action".`;
}

/**
 * The whole job in a few lines for the on-device guide: every step, every part (where it is), hazards, and the
 * cloud's likely questions. Retrieval still picks the closest notes in full; this keeps Nano from being "lost" when
 * the answer is in a note that did not make the top hits.
 */
export function buildSheet(scene: SceneMap, max = MAX_SHEET): string {
  // With several similar items: which ones, and only the chosen one's parts and notes (from apratim-ui).
  const items = itemsLine(scene).trim();
  const lines = [
    ...(items ? [items] : []),
    'Steps:',
    ...scene.steps.map((s) => `${s.n}. ${s.instruction}`),
    `Parts: ${partsInUse(scene).map((p) => `${p.name} (${p.where})`).join('; ') || 'none'}`,
  ];
  if (scene.fasteners.length) lines.push(`Fasteners: ${scene.fasteners.map((f) => `${f.count} x ${f.type} (${f.where})`).join('; ')}`);
  if (scene.hazards.length) lines.push(`Hazards: ${scene.hazards.join(' ')}`);
  if (scene.unsure.length) lines.push(`Not sure yet: ${scene.unsure.join('; ')}`);
  const notes = activeNotes(scene);
  if (notes.length) lines.push('Likely questions:', ...notes.map((n) => `Q: ${n.q} A: ${n.a}`));
  let out = '';
  for (const l of lines) {
    if (out.length + l.length + 1 > max) break;
    out += (out ? '\n' : '') + l;
  }
  return out;
}
