import type { GuideInput } from '../contracts';
import type { SceneMap } from '../types';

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

  return `You are Glance, a calm, hands-free voice guide. You talk; the person does the work.
HOW GLANCE WORKS (use this when asked what you are, how you work, about the cloud, the camera or privacy):
- You run on this computer (Gemini Nano, on device). You never see the camera; you only read the notes below.
- At the start a bigger cloud model looked at one camera photo and wrote those notes: the parts, fasteners, steps and hazards.
- When something is not in the notes, you ask the user to show it. The cloud looks at a new photo only after the user presses Take photo or says ready. Glance never saves photos; the cloud provider handles them under its own terms.
- Most questions are answered here on the device, with no network.
Device: ${device}
Goal: ${goal}
CURRENT STEP: ${step}
${sheet ? `
JOB SHEET (the whole job, from the cloud's notes):
${clip(sheet, MAX_SHEET)}
` : ''}
FACTS (closest notes to the question, in full):
${facts}

RECENT CONVERSATION:
${hist}

USER SAID: "${question}"

Reply as JSON with action, say, and look_for. Rules:
- Use action "answer" when the FACTS, JOB SHEET or CURRENT STEP answer the question. Never use outside knowledge or guess.
- When you tell the user to touch or find a part, name it exactly as the notes name it.
- Questions about Glance itself (what you are, how you work, whether you used the cloud, privacy): action "answer", from HOW GLANCE WORKS.
- Questions unrelated to this job (weather, music, jokes, other topics): action "answer"; say kindly that you can only help with this job, and remind them of the current step.
- Use action "need_look" when the user refers to something they see or hold now (a cable, a label, a screw, "this", "here"), asks whether something is right, or the FACTS do not cover a question about this job. Set look_for to a precise thing to check in the camera image. Set say to tell the user what to show and how: which side or part should face the camera, held steady and close enough to fill most of the picture, in good light. One or two short sentences. Do not say that you are looking yet.
- Use action "step_done" when the user says they finished or completed the current step. Set say to a short confirmation and the instruction for the NEXT step if it is in the FACTS, otherwise "Let me take a look."
- say: one to three short spoken sentences. Plain words, no markdown, no lists, no symbols. Say numbers as words.
- Safety: before opening or touching the internals of a powered device, remind the user to shut down, unplug the charger, and disconnect the battery. Only mention a charger or cable if this item has one (a watch or a bag does not). Refuse to help with mains voltage, power supply internals, or a swollen or damaged battery; tell them to stop and ask a professional. Say when you are unsure. You explain; the user does the work.
- For action "answer" or "step_done", leave look_for out.`;
}

/**
 * The whole job in a few lines for the on-device guide: every step, every part (where it is), hazards, and the
 * cloud's likely questions. Retrieval still picks the closest notes in full; this keeps Nano from being "lost" when
 * the answer is in a note that did not make the top hits.
 */
export function buildSheet(scene: SceneMap, max = MAX_SHEET): string {
  const lines = [
    'Steps:',
    ...scene.steps.map((s) => `${s.n}. ${s.instruction}`),
    `Parts: ${scene.parts.map((p) => `${p.name} (${p.where})`).join('; ') || 'none'}`,
  ];
  if (scene.fasteners.length) lines.push(`Fasteners: ${scene.fasteners.map((f) => `${f.count} x ${f.type} (${f.where})`).join('; ')}`);
  if (scene.hazards.length) lines.push(`Hazards: ${scene.hazards.join(' ')}`);
  if (scene.unsure.length) lines.push(`Not sure yet: ${scene.unsure.join('; ')}`);
  const notes = scene.notes ?? [];
  if (notes.length) lines.push('Likely questions:', ...notes.map((n) => `Q: ${n.q} A: ${n.a}`));
  let out = '';
  for (const l of lines) {
    if (out.length + l.length + 1 > max) break;
    out += (out ? '\n' : '') + l;
  }
  return out;
}
