// Voice commands handled by plain rules: instant, no model, works offline.
// Only short, whole-utterance commands match, so real questions ("what's next after the fan?") still go to the guide.

export type Command = 'next' | 'done' | 'back' | 'repeat' | 'where' | 'slower' | 'faster' | 'stop' | 'help';

const PATTERNS: [Command, RegExp][] = [
  ['next', /^(next|next step|next one|go on|carry on|continue|move on|go to the next step|skip this step|done next)$/],
  // "Done" moves on like "next", read from the plan: Nano tended to repeat its last line instead of the next step.
  ['done', /^(done|done done|all done|step done|i'?m done|i am done|i'?m finished|i am finished|finished|i'?ve finished|i have finished|i'?ve done it|i have done it|i did it|did it|that'?s done|that is done|it'?s done|it is done|completed|complete)$/],
  ['back', /^(back|go back|previous|previous step|last step|step back|go to the previous step|one step back)$/],
  ['repeat', /^(repeat|repeat that|repeat please|say that again|say it again|again|come again|what did you say|pardon|sorry what|one more time)$/],
  ['where', /^(where am i|what step am i on|which step am i on|which step|what step is this|what is the current step|current step|what step|how far am i|how many steps left)$/],
  ['slower', /^(slower|slow down|speak slower|talk slower|speak more slowly|more slowly)$/],
  ['faster', /^(faster|speed up|speak faster|talk faster|quicker)$/],
  ['stop', /^(stop|quiet|be quiet|shh+|hush|stop talking|silence|pause|cancel)$/],
  ['help', /^(help|what can i say|commands|voice commands|what can you do)$/],
];

/** Normalises speech: lower case, no punctuation, no fillers like "okay", "hey glance", "please". */
export function normalizeUtterance(text: string): string {
  let t = text.toLowerCase().replace(/[’']/g, "'").replace(/what's/g, 'what is').replace(/[^a-z' ]+/g, ' ');
  t = t.replace(/\s+/g, ' ').trim();
  const lead = /^(ok|okay|hey|hi|so|um+|uh+|glance|please|now|and|alright|all right)\s+/;
  const trail = /\s+(please|glance|now|thanks|thank you)$/;
  for (let i = 0; i < 4; i++) t = t.replace(lead, '').replace(trail, '');
  return t.trim();
}

export function parseCommand(text: string): Command | null {
  const t = normalizeUtterance(text);
  if (!t || t.split(' ').length > 7) return null;
  for (const [cmd, re] of PATTERNS) if (re.test(t)) return cmd;
  return null;
}

export const HELP_TEXT =
  'You can say done, next, back, repeat, where am I, slower, faster, or stop. Or ask me anything about this job.';
