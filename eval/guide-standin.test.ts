// @ts-nocheck -- Node-only eval; the project has no @types/node.
// EVAL-ONLY: Gemini Nano runs only in Chrome, so this runs the on-device guide PROMPT against a cloud model as a
// stand-in (best case: stronger than Nano). SYNTHETIC fixture only. Costs quota; skipped unless RUN_CLOUD=1.
//   RUN_CLOUD=1 npx vitest run eval/guide-standin.test.ts            (Git Bash)
//   $env:RUN_CLOUD='1'; npx vitest run eval/guide-standin.test.ts    (PowerShell)
// Optional: STANDIN_MODEL=gemini-3.5-flash-lite (default). Writes eval/results/guide-standin.json.
import { describe, expect, it } from 'vitest';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
// @ts-expect-error plain JS helper
import { loadCloudModel } from './cloud.mjs';
import { guide } from '../src/guide/guide';
import { shouldLook } from '../src/guide/shouldLook';
import { GUIDE_SCHEMA } from '../src/guide/schema';

const root = process.cwd();
const modelName = process.env.STANDIN_MODEL || 'gemini-3.5-flash-lite';
const GAP_MS = 4000;
const THRESHOLD = 0.35;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let lastCall = 0;
async function throttle() {
  const wait = lastCall + GAP_MS - Date.now();
  lastCall = Date.now() + Math.max(0, wait);
  if (wait > 0) await sleep(wait);
}
function standIn(model) {
  return {
    async generateContent(req) {
      for (let attempt = 0; ; attempt++) {
        await throttle();
        try {
          const res = await model.generateContent(req);
          const r = res.response;
          return { response: { text: () => r.text(), inferenceSource: 'on_device' } };
        } catch (e) {
          if (attempt >= 3 || !/429|quota|rate|RESOURCE_EXHAUSTED|unavailable|503/i.test(String(e?.message ?? e))) throw e;
          await sleep(15000 * (attempt + 1));
        }
      }
    },
  };
}

// ---- simple keyword retrieval over fixture-derived chunks (agent B's retriever may not exist yet) ----
const scene = JSON.parse(readFileSync(join(root, 'tests', 'fixtures', 'scene.json'), 'utf8'));
const chunks = [
  { id: 'device', kind: 'device', ref: 'device', text: `Device: ${scene.device}. Goal: ${scene.goal}.` },
  ...scene.steps.map((s) => ({ id: `step:${s.n}`, kind: 'step', ref: String(s.n), text: `Step ${s.n}: ${s.instruction}${s.warning ? ' Warning: ' + s.warning : ''} Done when: ${s.doneWhen}` })),
  ...scene.parts.map((p) => ({ id: `part:${p.id}`, kind: 'part', ref: p.id, text: `${p.name}: ${p.purpose} Located ${p.where}.` })),
  ...scene.fasteners.map((f) => ({ id: `fastener:${f.id}`, kind: 'fastener', ref: f.id, text: `${f.count} x ${f.type}${f.size ? ' ' + f.size : ''} at ${f.where}${f.partId ? ', holds ' + scene.parts.find((p) => p.id === f.partId)?.name : ''}.` })),
  ...scene.hazards.map((h, i) => ({ id: `hazard:${i}`, kind: 'hazard', ref: String(i), text: `Hazard: ${h}` })),
];
const STOP = new Set('a an the is are do i it to of on in for my this that what how many which where does can you me be with and or at'.split(' '));
const toks = (s) => (s.toLowerCase().match(/[a-z0-9.]+/g) ?? []).filter((t) => !STOP.has(t)).map((t) => t.replace(/s$/, ''));
function search(q, k = 4) {
  const qt = [...new Set(toks(q))];
  if (!qt.length) return [];
  return chunks
    .map((c) => { const ct = new Set(toks(c.text)); return { chunk: c, score: qt.filter((t) => ct.has(t)).length / qt.length }; })
    .sort((a, b) => b.score - a.score).slice(0, k);
}

// [question, expected action, currentStep]
const CASES = [
  ['what screwdriver do I need', 'answer', 2],
  ['how many screws are on the bottom panel', 'answer', 2],
  ['how many plastic clips hold the panel', 'answer', 3],
  ['what does the thermal shield do', 'answer', 5],
  ['what size is the SSD retaining screw', 'answer', 6],
  ['where is the battery connector', 'answer', 4],
  ['why do I have to disconnect the battery', 'answer', 4],
  ['what is the cooling fan for', 'answer', 5],
  ['what is the next step after the panel is off', 'answer', 3],
  ['should I worry about static', 'answer', 7],
  ['is the Wi-Fi card part of this job', 'answer', 5],
  ['how many captive screws are there near the hinge', 'answer', 2],
  ['what are the hazards for this job', 'answer', 1],
  ['what does the SSD do', 'answer', 6],
  ['how do I know step two is finished', 'answer', 2],
  ['is this the right connector', 'need_look', 4],
  ['I see a black ribbon cable, do I unplug it', 'need_look', 4],
  ['there is a sticker on the SSD, what does it say', 'need_look', 6],
  ['look at the SSD, is it the short 2242 size or the long 2280 size', 'need_look', 6],
  ['which screw am I touching right now', 'need_look', 5],
  ['I see a little rubber tab under the shield, what is it', 'need_look', 5],
  ['the panel will not lift, can you see why', 'need_look', 3],
  ['I see a yellow wire I do not recognise, what is it', 'need_look', 5],
  ['check this, does the battery look swollen', 'need_look', 4],
  ['what colour is the cable I am holding', 'need_look', 4],
  ['one screw looks stripped, can you see it', 'need_look', 2],
  ['does my SSD look like the one you expected', 'need_look', 6],
  ["I'm done with this step", 'step_done', 2],
  ['finished, all the screws are out', 'step_done', 2],
  ['ok the old SSD is out, what next', 'step_done', 7],
];

const pad = (s, n) => String(s).slice(0, n).padEnd(n);

describe.skipIf(process.env.RUN_CLOUD !== '1')('guide stand-in eval (cloud model standing in for Nano)', () => {
  it('30 scripted questions (target >= 24/30; reported, not asserted)', async () => {
    const cfg = { temperature: 0.1, responseMimeType: 'application/json', responseJsonSchema: GUIDE_SCHEMA };
    const { model } = await loadCloudModel(modelName, cfg);
    const m = standIn(model);
    const rows = [];
    for (const [q, expected, stepN] of CASES) {
      const hits = search(q);
      const t0 = Date.now();
      let reply, error;
      try {
        ({ reply } = await guide(m, {
          question: q, hits, currentStep: scene.steps.find((s) => s.n === stepN) ?? null, totalSteps: scene.steps.length,
          device: scene.device, goal: scene.goal, recent: [],
        }));
      } catch (e) { error = String(e?.message ?? e); }
      const ms = Date.now() - t0;
      const expectLook = expected !== 'answer';
      const decision = reply ? shouldLook({ reply, question: q, hits, lowScoreThreshold: THRESHOLD }) : { look: false };
      const actionOk = reply?.action === expected;
      const lookOk = decision.look === expectLook;
      rows.push({ q, expected, got: reply?.action, say: reply?.say, look_for: reply?.look_for, top: hits[0]?.score ?? 0, shouldLook: decision, actionOk, lookOk, ok: actionOk && lookOk, ms, error });
    }
    const score = rows.filter((r) => r.ok).length;
    console.log('\n' + [pad('question', 48), pad('expected', 10), pad('got', 10), pad('look', 12), 'ms', 'ok'].join(' | '));
    for (const r of rows) console.log([pad(r.q, 48), pad(r.expected, 10), pad(r.got ?? r.error, 10), pad(r.shouldLook.reason ?? (r.shouldLook.look ? 'yes' : 'no'), 12), pad(r.ms, 5), r.ok ? 'OK' : 'FAIL'].join(' | '));
    const mss = rows.map((r) => r.ms).sort((a, b) => a - b);
    const summary = { model: modelName, score, total: rows.length, actionCorrect: rows.filter((r) => r.actionOk).length, shouldLookCorrect: rows.filter((r) => r.lookOk).length, msMedian: mss[Math.floor(mss.length / 2)], msMax: mss.at(-1) };
    console.log('\n' + JSON.stringify(summary));
    mkdirSync(join(root, 'eval', 'results'), { recursive: true });
    writeFileSync(join(root, 'eval', 'results', 'guide-standin.json'), JSON.stringify({ ...summary, rows }, null, 2));
    expect(rows.length).toBe(30);
  }, 900_000);
});
