// Real-model retrieval eval. Downloads the embedding model in Node. Run:
//   RUN_EMBED=1 npx vitest run eval/rag-eval.test.ts            (default model)
//   RUN_EMBED=1 EMBED_MODEL=Xenova/all-MiniLM-L6-v2 npx vitest run eval/rag-eval.test.ts
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import type { SceneMap } from '../src/types';
import { chunkScene } from '../src/rag/chunk';
import { Bm25 } from '../src/rag/bm25';
import { createEmbedder } from '../src/rag/embedder';
import { createRetriever, dot, calibrationFor } from '../src/rag/retriever';

const scene = JSON.parse(readFileSync(new URL('../tests/fixtures/scene.json', import.meta.url), 'utf8')) as SceneMap;

// A hit counts if ANY expected chunk id is in the top 4.
const QUESTIONS: [string, string[]][] = [
  ['what screwdriver do I need', ['fastener:f1', 'fastener:f4', 'step:2', 'step:6']],
  ['where is the battery cable', ['part:p3', 'step:4']],
  ['how do I unplug the battery', ['step:4', 'part:p3']],
  ['the thing that stores my files', ['part:p4']],
  ['which screw holds the drive down', ['fastener:f4', 'part:p5', 'step:6']],
  ['how many screws are on the back cover', ['fastener:f1', 'fastener:f2', 'step:2']],
  ['how do I get the back cover off', ['step:3', 'part:p1']],
  ['is it safe to do this with the charger plugged in', ['step:1', 'hazard:0']],
  ['what if the battery is puffy', ['hazard:1', 'step:4']],
  ['do I need an anti static strap', ['hazard:2', 'step:7']],
  ['what is the little metal cover over the drive', ['part:p6', 'step:5']],
  ['where do I put the new drive in', ['step:8', 'step:7']],
  ['what does the fan do', ['part:p7']],
  ['can I open the power brick', ['hazard:3']],
  ['what are those plastic tabs around the edge', ['fastener:f3', 'step:3']],
  ['how do I know the lid is off', ['step:3']],
  ['what is the wireless card', ['part:p8']],
  ['which way does the old drive come out', ['step:6', 'step:7']],
  ['how many steps are there', ['device']],
  ['what are we doing', ['device']],
];

// Not answerable from the Scene Map. The first group is about the job but needs a new look (the guide's
// need_look should catch these; retrieval scores them high because the topic matches). The second group is
// unrelated, which is what the low-score threshold is for.
const NEEDS_LOOK = [
  'what does the sticker on the SSD say',
  'what is the serial number of this laptop',
  'how much storage is on this drive',
  'what colour is the motherboard',
  'is this screw stripped',
  'did I put the connector back right',
];
const UNRELATED = [
  'will this void my warranty',
  'what is the weather like today',
  'play some music',
  'how do I bake sourdough bread',
  'who won the football match',
  'translate hello into french',
];
const OFF_TOPIC = [...NEEDS_LOOK, ...UNRELATED];

const hitsFor = (ids: string[], expected: string[]) => ids.slice(0, 4).some((i) => expected.includes(i));

describe.skipIf(!process.env.RUN_EMBED)('rag eval (real embedder)', () => {
  it('measures recall, calibration and timing', async () => {
    const model = process.env.EMBED_MODEL || undefined;
    const emb = createEmbedder({ model });
    const t0 = performance.now();
    await emb.init();
    const initMs = performance.now() - t0;

    const { lo: COS_LO, hi: COS_HI } = calibrationFor(emb.name);
    const chunks = chunkScene(scene);
    const t1 = performance.now();
    const docVecs = await emb.embed(chunks.map((c) => c.text), 'document');
    const indexMs = performance.now() - t1;
    chunks.forEach((c, i) => (c.embedding = docVecs[i]));
    const bm = new Bm25(chunks.map((c) => c.text));

    const rank = (scores: number[]) =>
      chunks.map((c, i) => [c.id, scores[i]] as const).sort((a, b) => b[1] - a[1]);

    let nBm = 0, nEmb = 0, nHyb = 0;
    const qMs: number[] = [];
    const rows: string[] = [];
    const bestPos: number[] = [];
    const bestNeg: number[] = [];
    const cosPos: number[] = [];
    const cosNeg: number[] = [];
    const hybridSweep = [0, 0.5, 0.7, 0.85, 1];
    const sweepHits = hybridSweep.map(() => 0);

    // calibrated retriever (default params)
    const retr = createRetriever(emb);
    await retr.index(chunkScene(scene));

    for (const [q, exp] of QUESTIONS) {
      const ts = performance.now();
      const [qv] = await emb.embed([q], 'query');
      qMs.push(performance.now() - ts);
      const cos = docVecs.map((d) => dot(qv, d));
      const lex = bm.scores(q);
      cosPos.push(Math.max(...cos));
      const rb = rank(lex), re = rank(cos);
      const hyb = await retr.search(q, 4);
      const okB = hitsFor(rb.map((r) => r[0]), exp), okE = hitsFor(re.map((r) => r[0]), exp);
      const okH = hitsFor(hyb.map((h) => h.chunk.id), exp);
      nBm += +okB; nEmb += +okE; nHyb += +okH;
      hybridSweep.forEach((w, i) => {
        const cal = cos.map((c) => Math.max(0, Math.min(1, (c - COS_LO) / (COS_HI - COS_LO))));
        const s = cal.map((c, j) => w * c + (1 - w) * lex[j]);
        sweepHits[i] += +hitsFor(rank(s).map((r) => r[0]), exp);
      });
      bestPos.push(hyb[0].score);
      rows.push(`${okB ? 'B' : '-'}${okE ? 'E' : '-'}${okH ? 'H' : '-'} top=${hyb[0].chunk.id} s=${hyb[0].score.toFixed(2)} bm=${rb[0][1].toFixed(2)} cos=${re[0][1].toFixed(2)} | ${q}`);
    }

    const off: string[] = [];
    const bmPos = QUESTIONS.map(([q]) => Math.max(...bm.scores(q)));
    const bmNeg: number[] = [];
    for (const q of OFF_TOPIC) {
      const [qv] = await emb.embed([q], 'query');
      const cos = docVecs.map((d) => dot(qv, d));
      cosNeg.push(Math.max(...cos));
      const hyb = await retr.search(q, 4);
      bestNeg.push(hyb[0].score);
      bmNeg.push(Math.max(...bm.scores(q)));
      const tag = NEEDS_LOOK.includes(q) ? 'look' : 'unrel';
      off.push(`${tag} s=${hyb[0].score.toFixed(2)} bm=${bmNeg[bmNeg.length - 1].toFixed(2)} cosMax=${Math.max(...cos).toFixed(2)} top=${hyb[0].chunk.id} | ${q}`);
    }
    const nl = NEEDS_LOOK.length;
    const below = (a: number[], t: number) => a.filter((s) => s < t).length;
    const sweep = [0.15, 0.2, 0.25, 0.3, 0.35, 0.4].map((t) =>
      `  t=${t.toFixed(2)}  hybrid: on-topic looks ${below(bestPos, t)}/${bestPos.length}, needs-look caught ${below(bestNeg.slice(0, nl), t)}/${nl}, unrelated caught ${below(bestNeg.slice(nl), t)}/${UNRELATED.length}` +
      `  | bm25-only: on-topic looks ${below(bmPos, t)}/${bmPos.length}, needs-look ${below(bmNeg.slice(0, nl), t)}/${nl}, unrelated ${below(bmNeg.slice(nl), t)}/${UNRELATED.length}`);
    const fmt = (a: number[]) => [...a].sort((x, y) => x - y).map((x) => x.toFixed(2)).join(' ');

    const n = QUESTIONS.length;
    const avg = (a: number[]) => a.reduce((x, y) => x + y, 0) / a.length;
    const sorted = [...qMs].sort((a, b) => a - b);
    const report = [
      `MODEL ${emb.name}`,
      `recall@4  bm25=${nBm}/${n}  embeddings=${nEmb}/${n}  hybrid(0.7)=${nHyb}/${n}`,
      `hybrid weight sweep (w=${hybridSweep.join('/')}): ${sweepHits.join('/')}`,
      `init ${initMs.toFixed(0)} ms (cached files), index ${chunks.length} chunks ${indexMs.toFixed(0)} ms, query median ${sorted[Math.floor(n / 2)].toFixed(1)} ms mean ${avg(qMs).toFixed(1)} ms`,
      `top-1 raw cosine: on-topic min=${Math.min(...cosPos).toFixed(2)} mean=${avg(cosPos).toFixed(2)}; off-topic max=${Math.max(...cosNeg).toFixed(2)} mean=${avg(cosNeg).toFixed(2)}`,
      `top-1 final score (lo=${COS_LO}, hi=${COS_HI}): on-topic min=${Math.min(...bestPos).toFixed(2)} mean=${avg(bestPos).toFixed(2)}; off-topic max=${Math.max(...bestNeg).toFixed(2)}`,
      `on-topic below 0.35: ${bestPos.filter((s) => s < 0.35).length}/${n}; off-topic below 0.35: ${bestNeg.filter((s) => s < 0.35).length}/${OFF_TOPIC.length}`,
      `sorted top-1 hybrid: on-topic [${fmt(bestPos)}]`,
      `                     needs-look [${fmt(bestNeg.slice(0, nl))}]  unrelated [${fmt(bestNeg.slice(nl))}]`,
      `sorted top-1 bm25:   on-topic [${fmt(bmPos)}]`,
      `                     needs-look [${fmt(bmNeg.slice(0, nl))}]  unrelated [${fmt(bmNeg.slice(nl))}]`,
      '--- low-score threshold sweep (a look is taken when top score < t) ---',
      ...sweep,
      '--- per question (B=bm25 E=embed H=hybrid hit) ---',
      ...rows,
      '--- off-topic ---',
      ...off,
    ].join('\n');
    console.log('\n' + report);
    expect(nEmb).toBeGreaterThan(0);
  }, 600_000);
});
