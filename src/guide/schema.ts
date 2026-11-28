export const GUIDE_SCHEMA = {
  type: 'object',
  properties: {
    action: { type: 'string', enum: ['answer', 'need_look', 'step_done'] },
    say: { type: 'string' },
    look_for: { type: 'string' },
    kind: { type: 'string', enum: ['action', 'location', 'inspection'] },
    photo_hint: { type: 'string' },
  },
  required: ['action', 'say'],
} as const;
