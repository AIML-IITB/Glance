import type { GuideInput } from '../contracts';

const MAX_CHUNK = 400;
const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + '...' : s);

export function buildGuidePrompt(input: GuideInput): string {
  const { question, hits, currentStep, totalSteps, device, goal, recent } = input;
  const facts = hits.slice(0, 4).map((h, i) => `${i + 1}. ${clip(h.chunk.text, MAX_CHUNK)}`).join('\n') || '(none)';
  const step = currentStep
    ? `Step ${currentStep.n} of ${totalSteps}: ${clip(currentStep.instruction, MAX_CHUNK)}` +
      (currentStep.warning ? ` Warning: ${clip(currentStep.warning, 200)}` : '') +
      ` Done when: ${clip(currentStep.doneWhen, 200)}`
    : `No current step (of ${totalSteps}).`;
  const hist =
    recent.slice(-3).map((r) => `User: ${clip(r.heard, 200)}\nGlance: ${clip(r.said, 300)}`).join('\n') || '(none)';

  return `You are Glance, a calm voice guide helping a person with a repair. You talk; the person does the work.
Device: ${device}
Goal: ${goal}
CURRENT STEP: ${step}

FACTS (the only things you know):
${facts}

RECENT CONVERSATION:
${hist}

USER SAID: "${question}"

Reply as JSON with action, say, look_for and kind. Rules:
- Use action "answer" ONLY when the FACTS or CURRENT STEP directly answer the question. Never use outside knowledge or guess.
- Use action "need_look" when the user refers to something they see or hold now (a cable, a label, a screw, "this", "here"), or asks whether something is right, or the FACTS do not cover it. Set look_for to a precise thing to check in the camera image. Set say to "Let me take a look."
- Use action "step_done" when the user says they finished or completed the current step. Set say to a short confirmation and the instruction for the NEXT step if it is in the FACTS, otherwise "Let me take a look."
- say: one to three short spoken sentences. Plain words, no markdown, no lists, no symbols. Say numbers as words.
- Safety: before opening or touching internals, remind the user to shut down, unplug the charger, and disconnect the battery. Refuse to help with mains voltage, power supply internals, or a swollen or damaged battery; tell them to stop and ask a professional. Say when you are unsure. You explain; the user does the work.
- For action "answer" or "step_done", leave look_for out.
- kind: "location" if the answer says where something is, "inspection" if it says how to check something, otherwise "action".`;
}
