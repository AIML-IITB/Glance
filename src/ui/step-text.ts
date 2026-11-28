// Spoken lines often end by reading the current step ("... Step one. Unplug the kettle."), and moving to a step
// reads "Step 2. <instruction>". The talk screen already shows the step big at the top, so the transcript
// leaves that part out (the step card lights up while it is read instead). The spoken words don't change.

const NUMBER = '\\d+|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty';
const STEP = new RegExp(`(?:^|\\s)Step\\s+(?:${NUMBER})[.:,]?\\s+`, 'gi');

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

/**
 * Splits off a trailing "Step N. <instruction>" when it reads exactly this step's instruction.
 * `rest` is the text before it (may be empty: the line was only the step reading); `stepAt` is where the step
 * reading starts in `text`, or -1 if there is none. `rest` is a prefix of `text`, so character positions in it
 * are the same as in `text` (the karaoke highlighting keeps working).
 */
export function splitStepReading(text: string, instruction: string | undefined): { rest: string; stepAt: number } {
  if (!instruction) return { rest: text, stepAt: -1 };
  let last: RegExpExecArray | null = null;
  for (const m of text.matchAll(STEP)) last = m as RegExpExecArray;
  if (!last) return { rest: text, stepAt: -1 };
  const after = text.slice(last.index + last[0].length);
  if (norm(after) !== norm(instruction)) return { rest: text, stepAt: -1 };
  const stepAt = last.index + (last[0].length - last[0].trimStart().length);
  return { rest: text.slice(0, stepAt).trimEnd(), stepAt };
}
