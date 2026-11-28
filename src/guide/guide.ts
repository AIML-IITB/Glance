import type { GuideFn } from '../contracts';
import type { GuideAction, GuideReply, StepKind } from '../types';
import { buildGuidePrompt } from './prompt';

const ACTIONS: GuideAction[] = ['answer', 'need_look', 'step_done'];
const KINDS: StepKind[] = ['action', 'location', 'inspection'];

export function parseGuideReply(raw: string, question: string): GuideReply {
  const fallback: GuideReply = { action: 'need_look', say: 'Let me take a look.', look_for: question };
  try {
    let t = String(raw ?? '').trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
    const a = t.indexOf('{');
    const b = t.lastIndexOf('}');
    if (a < 0 || b <= a) return fallback;
    t = t.slice(a, b + 1);
    const o = JSON.parse(t);
    if (!o || typeof o !== 'object' || !ACTIONS.includes(o.action)) return fallback;
    const say = typeof o.say === 'string' ? o.say.replace(/[*_#`]/g, '').trim() : '';
    if (!say) return fallback;
    const reply: GuideReply = { action: o.action, say };
    const lf = typeof o.look_for === 'string' ? o.look_for.trim() : '';
    if (o.action === 'need_look') reply.look_for = lf || question;
    else if (lf) reply.look_for = lf;
    if (KINDS.includes(o.kind)) reply.kind = o.kind;
    const hint = typeof o.photo_hint === 'string' ? o.photo_hint.replace(/[*_#`]/g, '').trim() : '';
    if (hint) reply.photo_hint = hint;
    return reply;
  } catch {
    return fallback;
  }
}

export const guide: GuideFn = async (model, input) => {
  const res = await model.generateContent(buildGuidePrompt(input));
  const r = res.response;
  let text = '';
  try {
    text = r.text();
  } catch {
    /* junk reply handled by the parser */
  }
  return {
    reply: parseGuideReply(text, input.question),
    source: r.inferenceSource === 'in_cloud' ? 'in_cloud' : 'on_device',
  };
};
