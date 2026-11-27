import type { ShouldLookFn } from '../contracts';

const USER_LOOK =
  /\b(look at|take a look|have a look|see this|see that|can you see|do you see|check this|check that|is this (the|right|correct|it)|is that (the|right|correct|it)|this the one|that the one|what is this|what's this|what does this)\b/i;

/** Questions about Glance itself or small talk: a photo can't help, so a weak search match doesn't suggest one. */
const META =
  /\b(glance|cloud|on.?device|nano|gemini|offline|online|internet|network|privacy|private|stored?|who are you|what are you|how do you work|thanks?|thank you|hello|hi|hey|good (morning|evening|night))\b/i;

export const shouldLook: ShouldLookFn = ({ reply, question, hits, lowScoreThreshold }) => {
  if (reply.action === 'need_look') return { look: true, reason: 'model_asked' };
  if (USER_LOOK.test(question) || /^\s*look\b/i.test(question)) return { look: true, reason: 'user_asked' };
  if (reply.action === 'step_done') return { look: true, reason: 'step_done' };
  const top = hits.length ? Math.max(...hits.map((h) => h.score)) : 0;
  // Weak retrieval suggests a look (the session only offers it quietly), except for questions a photo can't help with.
  if (top < lowScoreThreshold && !META.test(question)) return { look: true, reason: 'low_score' };
  return { look: false };
};
