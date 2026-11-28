// @ts-nocheck -- Node-only script; the project has no @types/node.
// Real-cloud box accuracy eval (costs quota; skipped unless RUN_CLOUD=1).
//   RUN_CLOUD=1 npx vitest run eval/box-eval.test.ts --silent=false
// Photos: eval/photos/*.jpg (git-ignored; see eval/photos/SOURCES.md). Ground truth below was marked by hand
// as [ymin, xmin, ymax, xmax] in 0..1000. Results: eval/results/boxes.json, drawn by eval/draw_boxes.py.
//
// Variants:
//   app-lite    the app's first look today: one big Scene Map JSON with a box on every part (gemini-3.5-flash-lite)
//   detect-lite a dedicated "find these items" call in Gemini's box_2d + label format (gemini-3.5-flash-lite)
//   detect-flash the same on gemini-3.8-flash
//   app-flash   the app's first look on gemini-3.8-flash
//   loc-lite    what the app does now: first look, then a separate locate call on its own part names (2 calls)
import { describe, expect, it } from 'vitest';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
// @ts-expect-error plain JS helper
import { loadCloudModel } from './cloud.mjs';
import { firstLook, locate, lookAgain, parseBox, parseJsonObject } from '../src/scene/look';
import { LOCATE_SCHEMA, SCENE_MAP_SCHEMA, SCENE_UPDATE_SCHEMA } from '../src/scene/schema';

type Box = [number, number, number, number];
interface Target { name: string; match: RegExp; truth: Box[] }
interface Photo { file: string; goal: string; targets: Target[] }

export const PHOTOS: Photo[] = [
  { file: 'usbc-port.jpg', goal: 'clean the charging port of this phone',
    targets: [{ name: 'USB-C charging port', match: /usb|charg|port/i, truth: [[673, 449, 753, 559]] }] },
  { file: 'usbc-small.jpg', goal: 'clean the charging port of this phone',
    targets: [{ name: 'USB-C charging port', match: /usb|charg|port/i, truth: [[653, 508, 681, 552]] }] },
  { file: 'laptop-open.jpg', goal: 'replace the SSD in this laptop',
    targets: [
      { name: 'M.2 SSD', match: /ssd|m\.2|nvme|storage/i, truth: [[561, 98, 644, 305], [519, 688, 597, 883]] },
      { name: 'RAM modules', match: /ram|memory|so-?dimm/i, truth: [[394, 480, 680, 668]] },
    ] },
  { file: 'sim-insert.jpg', goal: 'put a new SIM card in this phone',
    targets: [{ name: 'SIM card tray', match: /sim|tray/i, truth: [[463, 319, 586, 391]] }] },
  { file: 'sim-tray.jpg', goal: 'put a new SIM card in this phone',
    targets: [{ name: 'SIM card tray', match: /sim|tray/i, truth: [[613, 48, 776, 262]] }] },
  { file: 'steam-iron.jpg', goal: 'clean the soleplate of this iron',
    targets: [
      { name: 'soleplate', match: /sole|plate|base/i, truth: [[447, 63, 765, 672]] },
      { name: 'rating label sticker', match: /label|sticker|rating/i, truth: [[544, 713, 635, 791]] },
    ] },
  { file: 'thinkpad-bay.jpg', goal: 'take out the M.2 SSD adapter from this laptop',
    targets: [
      { name: 'ExpressCard M.2 SSD adapter', match: /adapter|expresscard|ssd|m\.2|cage|bay/i, truth: [[265, 180, 858, 809]] },
      { name: 'screw holding the adapter', match: /screw/i, truth: [[733, 348, 771, 383]] },
    ] },
  // Hard case from a live test: dim 720p webcam frame of a chronograph held in the hand (team member's own photo,
  // not committed). The app once boxed the top pusher and called it the crown.
  ...['watch-dim.jpg', 'watch-bright.jpg'].map((file) => ({ file, goal: 'set the time on this watch',
    targets: [
      { name: 'crown', match: /crown|winder/i, truth: [[417, 597, 478, 620]] as Box[] },
      { name: 'top pusher button', match: /push|button/i, truth: [[255, 562, 296, 586]] as Box[] },
    ] })),
];

export function iou(a: Box, b: Box): number {
  const y0 = Math.max(a[0], b[0]), x0 = Math.max(a[1], b[1]), y1 = Math.min(a[2], b[2]), x1 = Math.min(a[3], b[3]);
  const inter = Math.max(0, y1 - y0) * Math.max(0, x1 - x0);
  const area = (r: Box) => (r[2] - r[0]) * (r[3] - r[1]);
  return inter / (area(a) + area(b) - inter || 1);
}
const centreIn = (p: Box, t: Box) => {
  const cy = (p[0] + p[2]) / 2, cx = (p[1] + p[3]) / 2;
  return cy >= t[0] && cy <= t[2] && cx >= t[1] && cx <= t[3];
};

const DETECT_SCHEMA = {
  type: 'object',
  properties: {
    items: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          label: { type: 'string' },
          box_2d: { type: 'array', items: { type: 'integer' }, description: '[ymin, xmin, ymax, xmax] normalised to 0-1000' },
        },
        required: ['label', 'box_2d'],
      },
    },
  },
  required: ['items'],
};

export const detectPrompt = (names: string[]) =>
  `Detect these items in the image: ${names.map((n) => `"${n}"`).join(', ')}.
Return JSON {"items": [{"label": <the item name as given>, "box_2d": [ymin, xmin, ymax, xmax]}]}, with box_2d normalised to 0-1000.
Give one tight box per item, around the item itself only. If an item is not visible, leave it out.`;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function call(model, parts) {
  for (let i = 0; ; i++) {
    try {
      return (await model.generateContent(parts)).response;
    } catch (e) {
      if (i >= 3 || !/429|503|500|exhausted|unavailable|timed out/i.test(String(e?.message ?? e))) throw e;
      await sleep([3000, 8000, 20000][i]);
    }
  }
}

const root = process.cwd();
const dir = join(root, 'eval', 'photos');
const variants = (process.env.BOX_VARIANTS ?? 'app-lite,detect-lite,detect-flash,app-flash').split(',');
const only = process.env.BOX_PHOTOS ? process.env.BOX_PHOTOS.split(',') : null;
const MODELS = { lite: 'gemini-3.5-flash-lite', flash: 'gemini-3.8-flash' };
// again-lite: first look + one look again per target (2+ calls per photo).

describe.skipIf(process.env.RUN_CLOUD !== '1')('box eval (real cloud)', () => {
  it('runs all variants', async () => {
    const photos = PHOTOS.filter((p) => existsSync(join(dir, p.file)) && (!only || only.includes(p.file)));
    expect(photos.length).toBeGreaterThan(0);
    const out = [];
    for (const v of variants) {
      const [kind, size] = v.split('-');
      const modelName = MODELS[size];
      const cfg = (schema) => ({ temperature: 0.2, responseMimeType: 'application/json', responseJsonSchema: schema });
      const { model } = await loadCloudModel(modelName, cfg(kind === 'detect' ? DETECT_SCHEMA : SCENE_MAP_SCHEMA));
      const updateModel = kind === 'again' ? (await loadCloudModel(modelName, cfg(SCENE_UPDATE_SCHEMA))).model : null;
      const locateModel = kind === 'loc' ? (await loadCloudModel(modelName, cfg(LOCATE_SCHEMA))).model : null;
      for (const p of photos) {
        const base64 = readFileSync(join(dir, p.file)).toString('base64');
        const t0 = Date.now();
        const preds: Record<string, { label: string; box: Box } | null> = {};
        let usage = null;
        try {
          if (kind === 'again') {
            // The in-app "where is X?" path: first look, then a look again asking for each target (focus + box).
            const frame = { base64, mimeType: 'image/jpeg', width: 0, height: 0 };
            const scene = await firstLook(model, frame, p.goal, { backoffMs: [3000, 8000, 20000] });
            for (const t of p.targets) {
              const u = await lookAgain(updateModel, frame, { scene, currentStep: 1, lookFor: t.name, question: `Where is the ${t.name}?` }, { backoffMs: [3000, 8000, 20000] });
              const items = [...u.addParts, ...u.updateParts].map((x) => ({ id: x.id, label: x.name, box: x.box }))
                .concat(u.addFasteners.map((x) => ({ id: x.id, label: x.type, box: x.box })));
              preds[t.name] = items.find((i) => i.box && (u.focus ?? []).includes(i.id)) ?? items.find((i) => i.box && t.match.test(i.label)) ?? null;
            }
          } else if (kind === 'loc') {
            const frame = { base64, mimeType: 'image/jpeg', width: 0, height: 0 };
            const scene = await firstLook(model, frame, p.goal, { backoffMs: [3000, 8000, 20000] });
            const items = [...scene.parts.map((x) => ({ id: x.id, name: x.name, where: x.where })), ...scene.fasteners.map((x) => ({ id: x.id, name: x.type, where: x.where }))];
            const found = await locate(locateModel, frame, items, { backoffMs: [3000, 8000, 20000] });
            for (const t of p.targets) {
              const it = items.find((i) => found[i.id] && t.match.test(i.name));
              preds[t.name] = it ? { label: it.name, box: found[it.id] } : null;
            }
          } else if (kind === 'app') {
            const scene = await firstLook(model, { base64, mimeType: 'image/jpeg', width: 0, height: 0 }, p.goal, { backoffMs: [3000, 8000, 20000] });
            const items = [...scene.parts.map((x) => ({ label: x.name, box: x.box })), ...scene.fasteners.map((x) => ({ label: x.type, box: x.box }))];
            for (const t of p.targets) preds[t.name] = items.find((i) => i.box && t.match.test(i.label)) ?? null;
          } else {
            const r = await call(model, [{ inlineData: { mimeType: 'image/jpeg', data: base64 } }, { text: detectPrompt(p.targets.map((t) => t.name)) }]);
            usage = r.usageMetadata ?? null;
            const items = (parseJsonObject(r.text()).items ?? []).map((i) => ({ label: String(i.label ?? ''), box: parseBox(i.box_2d) }));
            for (const t of p.targets) {
              const exact = items.find((i) => i.box && i.label.toLowerCase() === t.name.toLowerCase());
              preds[t.name] = exact ?? items.find((i) => i.box && t.match.test(i.label)) ?? null;
            }
          }
        } catch (e) {
          console.log(`  ${v} ${p.file}: ERROR ${String(e?.message ?? e).slice(0, 160)}`);
        }
        const ms = Date.now() - t0;
        for (const t of p.targets) {
          const pr = preds[t.name];
          const best = pr ? Math.max(...t.truth.map((g) => iou(pr.box, g))) : 0;
          const hit = pr ? t.truth.some((g) => centreIn(pr.box, g)) : false;
          out.push({ variant: v, model: modelName, file: p.file, target: t.name, label: pr?.label ?? null, box: pr?.box ?? null, truth: t.truth, iou: +best.toFixed(3), centreHit: hit, ms, usage });
          console.log(`  ${v.padEnd(12)} ${p.file.padEnd(17)} ${t.name.padEnd(28)} iou=${best.toFixed(2)} centre=${hit ? 'Y' : 'n'}  ${pr ? `${JSON.stringify(pr.box)} "${pr.label}"` : 'not found'}`);
        }
        mkdirSync(join(root, 'eval', 'results'), { recursive: true });
        writeFileSync(join(root, 'eval', 'results', `boxes-${process.env.BOX_TAG ?? 'run'}.json`), JSON.stringify(out, null, 2));
        await sleep(1500);
      }
    }
    mkdirSync(join(root, 'eval', 'results'), { recursive: true });
    writeFileSync(join(root, 'eval', 'results', 'boxes.json'), JSON.stringify(out, null, 2));
    console.log('\nSummary (mean IoU, centre hits):');
    for (const v of variants) {
      const rows = out.filter((r) => r.variant === v);
      const mean = rows.reduce((s, r) => s + r.iou, 0) / (rows.length || 1);
      console.log(`  ${v.padEnd(12)} mean IoU ${mean.toFixed(2)}   centre on target ${rows.filter((r) => r.centreHit).length}/${rows.length}   not found ${rows.filter((r) => !r.box).length}`);
    }
  }, 900_000);
});
