import type { ShouldLookFn } from '../contracts';

const USER_LOOK =
  /\b(look at|take a look|have a look|see this|see that|can you see|do you see|check this|check that|is this (the|right|correct|it)|is that (the|right|correct|it)|this the one|that the one|what is this|what's this|what does this)\b/i;

export const shouldLook: ShouldLookFn = ({ reply, question, hits, lowScoreThreshold }) => {
  if (reply.action === 'need_look') return { look: true, reason: 'model_asked' };
  if (USER_LOOK.test(question) || /^\s*look\b/i.test(question)) return { look: true, reason: 'user_asked' };
  if (reply.action === 'step_done') return { look: true, reason: 'step_done' };
  const top = hits.length ? Math.max(...hits.map((h) => h.score)) : 0;
  // Only a confident answer to a general question is allowed to skip a look when retrieval is weak.
  if (top < lowScoreThreshold) return { look: true, reason: 'low_score' };
  return { look: false };
};
