// Flat JSON schemas for Gemini `responseJsonSchema`. No $ref, no oneOf/anyOf, no additionalProperties.
const str = (description: string) => ({ type: 'string', description });

const PART = {
  type: 'object',
  properties: {
    id: str('Part id like "p1".'),
    name: str('Plain name, e.g. "M.2 SSD".'),
    where: str('Where it is in the picture, in plain words (no numbers or coordinates).'),
    purpose: str('What it does, one short line.'),
    of: str('Only when there are choices: the id of the choice this part belongs to (c1, c2, ...). Empty if it is shared or there are no choices.'),
  },
  required: ['id', 'name', 'where', 'purpose'],
};

const FASTENER = {
  type: 'object',
  properties: {
    id: str('Fastener id like "f1".'),
    type: str('e.g. "Phillips #0 screw", "Torx T5 screw", "plastic clip".'),
    size: str('e.g. "M2 x 3mm". Empty string if unknown.'),
    where: str('Where, in plain words.'),
    count: { type: 'integer', description: 'How many of this kind are visible.' },
    partId: str('Id of the part it holds, or empty string.'),
  },
  required: ['id', 'type', 'where', 'count'],
};

const STEP = {
  type: 'object',
  properties: {
    n: { type: 'integer', description: 'Step number, starting at 1.' },
    instruction: str('One short sentence that can be spoken aloud.'),
    partIds: { type: 'array', items: { type: 'string' } },
    fastenerIds: { type: 'array', items: { type: 'string' } },
    warning: str('Safety warning for this step, or empty string.'),
    doneWhen: str('How the user can tell this step is finished.'),
    kind: { type: 'string', enum: ['inspection', 'action', 'testing'], description: 'inspection = look at or check something, action = do something by hand, testing = try it out to confirm it works.' },
  },
  required: ['n', 'instruction', 'partIds', 'fastenerIds', 'doneWhen'],
};

const strArray = { type: 'array', items: { type: 'string' } };

const NOTES = {
  type: 'array',
  description: 'Questions the user is likely to ask about this job, each with a short spoken answer.',
  items: {
    type: 'object',
    properties: { q: str('A likely question, in the user\'s words.'), a: str('Its answer: one or two short spoken sentences.') },
    required: ['q', 'a'],
  },
};

/** Several similar items the user could mean, each with its own plan (from Apratim's apratim-ui branch). */
const CHOICES = {
  type: 'array',
  description: 'Only if the picture shows several similar items the user could be working with (for example two extinguishers). One entry per item, at most 3. Empty otherwise.',
  items: {
    type: 'object',
    properties: {
      label: str('What the user would call it, e.g. "CO2 extinguisher".'),
      tell: str('How to tell it apart in the picture, in words, e.g. "the black one on the right, with a horn".'),
      aliases: { type: 'array', items: { type: 'string' }, description: 'Other words a user might use for it: "carbon dioxide", "black one", "right one".' },
      device: str('What this item is, as specifically as you can see.'),
      steps: { type: 'array', items: STEP },
      notes: {
        type: 'array',
        description: 'Likely questions about this item only, with short spoken answers.',
        items: { type: 'object', properties: { q: str('A likely question.'), a: str('Its short spoken answer.') }, required: ['q', 'a'] },
      },
    },
    required: ['label', 'tell', 'aliases', 'device', 'steps', 'notes'],
  },
};

/** SceneMap without id, version, createdAt (the code adds those). */
export const SCENE_MAP_SCHEMA: Record<string, unknown> = {
  type: 'object',
  properties: {
    goal: str('The goal in the user\'s words.'),
    device: str('What the device is, e.g. "14-inch laptop, bottom cover removed".'),
    summary: str('Spoken opening, two or three short sentences: what you see and the plan in brief.'),
    parts: { type: 'array', items: PART },
    fasteners: { type: 'array', items: FASTENER },
    steps: { type: 'array', items: STEP },
    hazards: strArray,
    unsure: strArray,
    notes: NOTES,
    choices: CHOICES,
  },
  required: ['goal', 'device', 'summary', 'parts', 'fasteners', 'steps', 'hazards', 'unsure', 'notes', 'choices'],
};

export const SCENE_UPDATE_SCHEMA: Record<string, unknown> = {
  type: 'object',
  properties: {
    answer: str('Spoken answer to the question, one or two short sentences.'),
    device: str('Only if the item is not what we thought: what it really is. Otherwise empty.'),
    addParts: { type: 'array', items: PART },
    updateParts: { type: 'array', items: PART },
    addFasteners: { type: 'array', items: FASTENER },
    replaceStepsFrom: { type: 'integer', description: 'If steps from this number onward must be replaced. Omit or 0 to append.' },
    steps: { type: 'array', items: STEP },
    currentStep: { type: 'integer', description: 'Step the user appears to be on, or 0 if unclear.' },
    unsure: strArray,
    notes: NOTES,
    needNewPhoto: { type: 'boolean', description: 'Only for an earlier photo: true if it cannot answer the question and a new photo is needed.' },
    newPhotoOf: str('If needNewPhoto: a short phrase naming what the user should photograph.'),
    highlights: {
      type: 'array',
      description: 'The visible parts the answer is about or tells the user to touch, boxed in this picture (1 to 4).',
      items: {
        type: 'object',
        properties: {
          label: str('Short name of the part, e.g. "Battery connector".'),
          box: { type: 'array', items: { type: 'integer' }, description: 'box_2d [ymin, xmin, ymax, xmax], each 0 to 1000.' },
        },
        required: ['label', 'box'],
      },
    },
  },
  required: ['answer', 'addParts', 'updateParts', 'addFasteners', 'steps', 'unsure'],
};

/** Find parts: every visible part, control or fastener, named and boxed (no goal needed). */
export const PARTS_SCHEMA: Record<string, unknown> = {
  type: 'object',
  properties: {
    items: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          label: str('Short name of the part, e.g. "Power button".'),
          box_2d: { type: 'array', items: { type: 'integer' }, description: '[ymin, xmin, ymax, xmax] normalised to 0-1000.' },
        },
        required: ['label', 'box_2d'],
      },
    },
  },
  required: ['items'],
};

/** "Find these named items": one tight box per item, Gemini's native box_2d format. */
export const LOCATE_SCHEMA: Record<string, unknown> = {
  type: 'object',
  properties: {
    items: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          n: { type: 'integer', description: 'The number of the item in the list you were given.' },
          label: str('The item name exactly as given.'),
          box_2d: { type: 'array', items: { type: 'integer' }, description: '[ymin, xmin, ymax, xmax] normalised to 0-1000.' },
        },
        required: ['n', 'label', 'box_2d'],
      },
    },
  },
  required: ['items'],
};
