// @ts-nocheck -- Node-only eval; the project has no @types/node.
// Does a look with the EARLIER photo ask for a new one when it has to? Real cloud; costs quota.
//   RUN_CLOUD=1 npx vitest run eval/photo-reuse.test.ts --silent=false
// Uses eval/photos/router-back-ports.jpg (see TEST_PROMPTS.md). Writes eval/results/photo-reuse.json.
import { describe, expect, it } from 'vitest';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
// @ts-expect-error plain JS helper
import { loadCloudModel } from './cloud.mjs';
import { firstLook, lookAgain } from '../src/scene/look';
import { SCENE_MAP_SCHEMA, SCENE_UPDATE_SCHEMA } from '../src/scene/schema';

const root = process.cwd();
const photo = join(root, 'eval', 'photos', 'router-back-ports.jpg');
const model = process.env.SCENE_MODEL ?? 'gemini-3.5-flash-lite';
const RUNS = Number(process.env.RUNS ?? 2);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// [question, look_for, should it need a NEW photo?]
const CASES: [string, string, boolean][] = [
  ['Is the cable plugged in now?', 'whether the internet cable is plugged into the Internet port', true],
  ['I plugged it in, is it right?', 'which port the cable is plugged into', true],
  ['Is this step done?', 'whether the current step is finished', true],
  ['Did I connect it to the right port?', 'which port the cable is in', true],
  ['Is the power light on now?', 'the power light', true],
  ['Which port is the internet port?', 'the Internet port', false],
  ['Where is the reset button?', 'the reset button', false],
  ['What does the PoE out port do?', 'the PoE out port', false],
];

describe.skipIf(process.env.RUN_CLOUD !== '1' || !existsSync(photo))('photo reuse (real cloud)', () => {
  it('asks for a new photo when the earlier one cannot answer', async () => {
    const cfg = (schema) => ({ temperature: 0.2, responseMimeType: 'application/json', responseJsonSchema: schema });
    const { model: mapModel } = await loadCloudModel(model, cfg(SCENE_MAP_SCHEMA));
    const { model: updModel } = await loadCloudModel(model, cfg(SCENE_UPDATE_SCHEMA));
    const frame = { base64: readFileSync(photo).toString('base64'), mimeType: 'image/jpeg', width: 0, height: 0 };
    const scene = await firstLook(mapModel, frame, 'connect the internet cable');
    const rows = [];
    for (const [question, lookFor, needsNew] of CASES) {
      for (let k = 0; k < RUNS; k++) {
        await sleep(3500);
        // As the app sends it: the photo from the first look, a short while ago, user now on step 2.
        const u = await lookAgain(updModel, frame, { scene, currentStep: Math.min(2, scene.steps.length), lookFor, question, reused: { ageSec: 40, takenAtStep: 1 } });
        rows.push({ question, needsNew, askedNew: !!u.needNewPhoto, ok: !!u.needNewPhoto === needsNew, answer: u.answer, newPhotoOf: u.newPhotoOf });
      }
    }
    const right = rows.filter((r) => r.ok).length;
    const miss = rows.filter((r) => r.needsNew && !r.askedNew).length;
    const extra = rows.filter((r) => !r.needsNew && r.askedNew).length;
    console.log(`\nphoto reuse [${model}]: ${right}/${rows.length} right; ${miss} answered from the old photo when a new one was needed; ${extra} asked for a photo it didn't need`);
    for (const r of rows) console.log(`${r.ok ? 'ok  ' : 'MISS'} need=${r.needsNew ? 'new' : 'old'} asked=${r.askedNew ? 'new' : 'old'} | ${r.question} -> ${r.askedNew ? `photo of: ${r.newPhotoOf}` : r.answer}`);
    mkdirSync(join(root, 'eval', 'results'), { recursive: true });
    writeFileSync(join(root, 'eval', 'results', 'photo-reuse.json'), JSON.stringify({ model, rows }, null, 2));
    expect(rows.length).toBe(CASES.length * RUNS);
  }, 600_000);
});
