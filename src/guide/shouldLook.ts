import type { ShouldLookFn } from '../contracts';

const USER_LOOK =
  /\b(look at|take a look|have a look|see this|see that|can you see|do you see|check this|check that|is this (the|right|correct|it)|is that (the|right|correct|it)|this the one|that the one|what is this|what's this|what does this|(are (these|those)|is (this|that|it))( \w+){0,2} (right|correct|ok|okay|worn|damaged|broken|bad|good|fine|loose|tight|seated|plugged)|(does|do) (this|that|these|those|it) look|how (does|do) (this|that|these|those) look)\b/i;

/** "Where is the …?" questions are answered with a highlighted photo rather than spoken directions. */
const WHERE = /^\s*(where|which one|which part|which port|which screw|show me|point to|find)\b/i;

export const shouldLook: ShouldLookFn = ({ reply, question, hits, lowScoreThreshold }) => {
  if (reply.kind === 'location' || WHERE.test(question)) return { look: true, reason: 'location' };
  if (reply.action === 'need_look') return { look: true, reason: 'model_asked' };
  if (USER_LOOK.test(question) || /^\s*look\b/i.test(question)) return { look: true, reason: 'user_asked' };
  if (reply.action === 'step_done') return { look: true, reason: 'step_done' };
  // No look for weak retrieval alone: Nano gets the whole-job sheet (buildSheet), so a low search score no longer
  // means it lacks the facts, and off-topic questions ("what's the weather?") scored low and wasted a cloud call.
  // Nano's need_look, the user's "is this right?", step done and location questions still look.
  // `hits` and `lowScoreThreshold` stay in the fixed ShouldLookFn contract but are unused here.
  void hits;
  void lowScoreThreshold;
  return { look: false };
};
