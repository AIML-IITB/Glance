// @ts-nocheck -- Node-only eval; the project has no @types/node.
// Several similar items (two extinguishers): does the first look write a plan per item, does the locate call box
// the items and their parts, and does the on-device guide (cloud stand-in, same prompt) answer about the item the
// user picked? Real cloud; costs quota (about 6 calls). Skipped unless RUN_CLOUD=1 and CHOICE_PHOTO is set.
//   RUN_CLOUD=1 CHOICE_PHOTO="/path/to/two-extinguishers.jpg" npx vitest run eval/choices-eval.test.ts --silent=false
// The photo is read from where it is; it is never copied into the repo. Writes eval/results/choices.json (git-ignored).
import { describe, expect, it } from 'vitest';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
// @ts-expect-error plain JS helper
import { loadCloudModel } from './cloud.mjs';
import { firstLook, locate, lookAgain } from '../src/scene/look';
import { LOCATE_SCHEMA, SCENE_MAP_SCHEMA, SCENE_UPDATE_SCHEMA } from '../src/scene/schema';
import { guide } from '../src/guide/guide';
import { GUIDE_SCHEMA } from '../src/guide/schema';
import { shouldLook } from '../src/guide/shouldLook';
import { createSession } from '../src/guide/session';
import { mergeUpdate } from '../src/scene/merge';
import { chunkScene } from '../src/rag/chunk';
import { createRetriever } from '../src/rag/retriever';

const photo = process.env.CHOICE_PHOTO ?? '';
const modelName = process.env.SCENE_MODEL ?? 'gemini-3.5-flash-lite';
const QUESTIONS = (process.env.QUESTIONS ?? "I'm using the CO2 one|does the CO2 one have a safety pin?|what do I pull out first?|where is the safety pin?|how far should I stand?").split('|');

describe.skipIf(process.env.RUN_CLOUD !== '1' || !photo || !existsSync(photo))('several similar items (real cloud)', () => {
  it('plans per item, switches on the device, answers about the chosen one', async () => {
    const cfg = (schema) => ({ temperature: 0.2, responseMimeType: 'application/json', responseJsonSchema: schema });
    const { model: mapModel } = await loadCloudModel(modelName, cfg(SCENE_MAP_SCHEMA));
    const { model: updModel } = await loadCloudModel(modelName, cfg(SCENE_UPDATE_SCHEMA));
    const { model: locModel } = await loadCloudModel(modelName, cfg(LOCATE_SCHEMA));
    const { model: guideModel } = await loadCloudModel(modelName, { temperature: 0.3, responseMimeType: 'application/json', responseJsonSchema: GUIDE_SCHEMA });
    const standIn = { generateContent: async (req) => { const r = (await guideModel.generateContent(req)).response; return { response: { text: () => r.text(), inferenceSource: 'on_device' } }; } };
    const frame = { base64: readFileSync(photo).toString('base64'), mimeType: 'image/jpeg', width: 1200, height: 1600 };
    const said = [];
    const calls = { look: 0, locate: 0, guide: 0, again: 0 };
    const session = createSession({
      camera: { start: async () => {}, stop: () => {}, active: true, capture: async () => frame },
      firstLook: async (m, f, g) => { calls.look++; return firstLook(mapModel, f, g); },
      lookAgain: async (m, f, c) => { calls.again++; return lookAgain(updModel, f, c); },
      mergeUpdate, chunkScene,
      retriever: createRetriever(),
      guide: async (m, input) => { calls.guide++; return guide(standIn, input); },
      shouldLook,
      sceneModel: mapModel, guideModel: standIn,
      locate: async (f, items) => { calls.locate++; return locate(locModel, f, items); },
      speaker: { speaking: false, cancel() {}, say: async (t) => { said.push(t); } },
      settings: { lowScoreThreshold: 0.3, maxLooks: 6 },
    });
    await session.start('how do I use this fire extinguisher');
    // Wait for the locate call to finish.
    for (let i = 0; i < 120 && (session.shown()?.locating ?? true); i++) await new Promise((r) => setTimeout(r, 500));
    const scene = session.state.scene;
    const out = {
      device: scene.device,
      choices: (scene.choices ?? []).map((c) => ({ id: c.id, label: c.label, tell: c.tell, aliases: c.aliases, steps: c.steps.map((s) => s.instruction), notes: c.notes?.length ?? 0 })),
      parts: scene.parts.map((p) => `${p.id} ${p.name}${p.of ? ` [${p.of}]` : ''}`),
      intro: said[0],
      boxes: session.shown()?.all.map((m) => `${m.id ?? '-'} ${m.label} ${m.box.join(',')}`),
      shownAtStart: session.shown()?.marks.map((m) => m.label),
      turns: [],
    };
    for (const q of QUESTIONS) {
      const before = { ...calls };
      const t = await session.ask(q);
      out.turns.push({
        q, said: t?.said, source: t?.source, look: t?.look ?? null, photoHint: t?.photoHint ?? null,
        marked: session.shown()?.marks.map((m) => m.label), markedBy: session.shown()?.from,
        cloudCalls: calls.again - before.again + calls.locate - before.locate, chosen: session.state.scene?.chosen,
      });
    }
    out.calls = calls;
    mkdirSync(join(process.cwd(), 'eval', 'results'), { recursive: true });
    writeFileSync(join(process.cwd(), 'eval', 'results', 'choices.json'), JSON.stringify(out, null, 2));
    console.log(JSON.stringify(out, null, 2));
    expect(scene.steps.length).toBeGreaterThan(0);
  }, 300_000);
});
