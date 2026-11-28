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

  return `You are Glance, a calm voice guide helping a person with a hands-on job. You talk; the person does the work.
A bigger cloud model looked at the user's photo and taught you this job: the JOB SHEET and FACTS below are its notes. You answer the user's questions yourself from those notes; the cloud is only asked to look again when you truly need to see something new.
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
- Use action "need_look" only when the user asks about something they are showing you right now ("this", "here", "is this right?"), or when nothing in the JOB SHEET, FACTS or CURRENT STEP covers a question about this job. Set look_for to a short phrase naming exactly what needs to be seen, for example "the ports on the back of the laptop". Set say to "Let me check." (Glance checks the last photo first and asks the user for a new one only if needed.)
- Use action "step_done" when the user says they finished or completed the current step. Set say to a short confirmation and the instruction for the NEXT step if it is in the FACTS, otherwise "Let me take a look."
- Be honest about what the notes cover. Never say a part or feature does not exist, is missing or is not there just because the notes don't mention it: say you are not sure and set photo_hint. If the RECENT CONVERSATION shows the user doubts an answer ("are you sure?", "I think it has one"), don't repeat it as fact: say what the notes say, that you may be wrong, and set photo_hint.
- If the JOB SHEET says the picture shows several similar items, answer about the one the user is using. If the user's words fit another item better, say so and ask which one they mean.
- photo_hint: only if a photo of one specific thing would make the answer surer, name that thing in a few words (for example "the top of the CO2 extinguisher"), and end say with a short, friendly offer such as "If you send a photo of the top, I can check." Never insist; the user may skip it. Otherwise leave it out.
- say: one to three short spoken sentences. Plain words, no markdown, no lists, no symbols. Say numbers as words.
- Safety: never tell the user to open, take apart or test inside anything that plugs into a wall socket (for example a kettle, iron, toaster, microwave, heater, washing machine, power adapter or power supply), even when it is unplugged; say no, it needs a qualified repairer. Refuse a swollen or damaged battery too: tell them to stop and ask a professional. For battery devices such as laptops and phones, before opening or touching internals, remind the user to shut down, unplug the charger, and disconnect the battery. Say when you are unsure. You explain; the user does the work.
- For action "answer" or "step_done", leave look_for out.
- kind: "location" if the answer says where something is, "inspection" if it says how to check something, otherwise "action".`;
}

/**
 * The whole job in a few lines for the on-device guide: every step, every part (where it is), hazards, and the
 * cloud's likely questions. Retrieval still picks the closest notes in full; this keeps the device from being
 * limited to the top hits.
 */
export function buildSheet(scene: SceneMap, max = MAX_SHEET): string {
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
