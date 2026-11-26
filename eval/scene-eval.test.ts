// @ts-nocheck -- Node-only script; the project has no @types/node.
// Real-cloud scene evaluation (costs quota; skipped unless RUN_CLOUD=1).
//   RUN_CLOUD=1 npx vitest run eval/scene-eval.test.ts            (Git Bash)
//   $env:RUN_CLOUD='1'; npx vitest run eval/scene-eval.test.ts    (PowerShell)
// Optional: SCENE_MODEL=gemini-3.5-flash-lite (default), SCENE_TAG=label for the results file name.
import { describe, expect, it } from 'vitest';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
// @ts-expect-error plain JS helper
import { loadCloudModel } from './cloud.mjs';
import { firstLook, lookAgain } from '../src/scene/look';
import { mergeUpdate } from '../src/scene/merge';
import { SCENE_MAP_SCHEMA, SCENE_UPDATE_SCHEMA } from '../src/scene/schema';

const root = process.cwd();
const dir = join(root, 'eval', 'photos');
const files = existsSync(dir) ? readdirSync(dir).filter((f) => /\.(jpe?g|png)$/i.test(f)) : [];
const goals = existsSync(join(dir, 'goals.json')) ? JSON.parse(readFileSync(join(dir, 'goals.json'), 'utf8')) : {};
const modelName = process.env.SCENE_MODEL ?? 'gemini-3.5-flash-lite';
const tag = process.env.SCENE_TAG ?? modelName;

describe.skipIf(process.env.RUN_CLOUD !== '1')(`scene eval (real cloud, ${modelName})`, () => {
  it('has photos', () => { expect(files.length).toBeGreaterThan(0); });

  for (const file of files) {
    it(`looks at ${file}`, async () => {
      const g = goals[file] ?? { goal: 'replace the SSD', question: 'What is that?', lookFor: 'what the user is pointing at' };
      const frame = { base64: readFileSync(join(dir, file)).toString('base64'), mimeType: 'image/jpeg', width: 0, height: 0 };
      const cfg = (schema) => ({ temperature: 0.2, responseMimeType: 'application/json', responseJsonSchema: schema });
      const { model: sceneModel } = await loadCloudModel(modelName, cfg(SCENE_MAP_SCHEMA));
      const { model: updateModel } = await loadCloudModel(modelName, cfg(SCENE_UPDATE_SCHEMA));

      const t0 = Date.now();
      const scene = await firstLook(sceneModel, frame, g.goal);
      const firstMs = Date.now() - t0;

      const t1 = Date.now();
      const update = await lookAgain(updateModel, frame, { scene, currentStep: 1, lookFor: g.lookFor, question: g.question });
      const againMs = Date.now() - t1;
      const merged = mergeUpdate(scene, update);

      mkdirSync(join(root, 'eval', 'results'), { recursive: true });
      writeFileSync(join(root, 'eval', 'results', `scene-${tag}-${file.replace(/\.[^.]+$/, '')}.json`),
        JSON.stringify({ model: modelName, goal: g.goal, question: g.question, firstMs, againMs, scene, update, merged }, null, 2));
      const longest = Math.max(0, ...scene.steps.map((s) => s.instruction.split(/\s+/).length));
      console.log(`\n${file} [${modelName}] goal="${g.goal}"\n  device: ${scene.device}\n` +
        `  parts: ${scene.parts.length}  fasteners: ${scene.fasteners.length}  steps: ${scene.steps.length} (longest ${longest} words)  hazards: ${scene.hazards.length}  unsure: ${scene.unsure.length}\n` +
        `  first look: ${firstMs} ms   look again: ${againMs} ms\n  answer: ${update.answer}`);
      expect(scene.parts.length + scene.steps.length).toBeGreaterThan(0);
    }, 300_000);
  }
});
