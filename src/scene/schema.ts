// Flat JSON schemas for Gemini `responseJsonSchema`. No $ref, no oneOf/anyOf, no additionalProperties.
const str = (description: string) => ({ type: 'string', description });

const PART = {
  type: 'object',
  properties: {
    id: str('Part id like "p1".'),
    name: str('Plain name, e.g. "M.2 SSD".'),
    where: str('Where it is in the picture, in plain words (no numbers or coordinates).'),
    purpose: str('What it does, one short line.'),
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
    kind: { type: 'string', enum: ['action', 'location', 'inspection'], description: 'action = do something, location = find something, inspection = check something.' },
  },
  required: ['n', 'instruction', 'partIds', 'fastenerIds', 'doneWhen'],
};

const strArray = { type: 'array', items: { type: 'string' } };

/** SceneMap without id, version, createdAt (the code adds those). */
export const SCENE_MAP_SCHEMA: Record<string, unknown> = {
  type: 'object',
  properties: {
    goal: str('The goal in the user\'s words.'),
    device: str('What the device is, e.g. "14-inch laptop, bottom cover removed".'),
    parts: { type: 'array', items: PART },
    fasteners: { type: 'array', items: FASTENER },
    steps: { type: 'array', items: STEP },
    hazards: strArray,
    unsure: strArray,
  },
  required: ['goal', 'device', 'parts', 'fasteners', 'steps', 'hazards', 'unsure'],
};

export const SCENE_UPDATE_SCHEMA: Record<string, unknown> = {
  type: 'object',
  properties: {
    answer: str('Spoken answer to the question, one or two short sentences.'),
    addParts: { type: 'array', items: PART },
    updateParts: { type: 'array', items: PART },
    addFasteners: { type: 'array', items: FASTENER },
    replaceStepsFrom: { type: 'integer', description: 'If steps from this number onward must be replaced. Omit or 0 to append.' },
    steps: { type: 'array', items: STEP },
    currentStep: { type: 'integer', description: 'Step the user appears to be on, or 0 if unclear.' },
    unsure: strArray,
    focus: {
      type: 'object',
      description: 'The one visible part the answer is about, or omit.',
      properties: {
        label: str('Short name of the part, e.g. "Battery connector".'),
        box: { type: 'array', items: { type: 'integer' }, description: 'box_2d [ymin, xmin, ymax, xmax], each 0 to 1000.' },
      },
      required: ['label', 'box'],
    },
  },
  required: ['answer', 'addParts', 'updateParts', 'addFasteners', 'steps', 'unsure'],
};
