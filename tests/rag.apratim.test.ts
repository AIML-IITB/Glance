import { describe, expect, it, vi } from 'vitest';
import fixture from './fixtures/scene.json';
import { chunkScene } from '../src/rag/chunk';
import { Bm25, stem, tokenize } from '../src/rag/bm25';
import { createRetriever } from '../src/rag/retriever';
import { l2normalize } from '../src/rag/embedder';
import type { Embedder } from '../src/contracts';
import type { Chunk, SceneMap } from '../src/types';

const S = fixture as unknown as SceneMap;
const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v));

describe('chunkScene', () => {
  const chunks = chunkScene(S);
  const byId = new Map(chunks.map((c) => [c.id, c]));

  it('makes one chunk per step, part, fastener and hazard, plus one device chunk', () => {
    expect(chunks).toHaveLength(1 + S.steps.length + S.parts.length + S.fasteners.length + S.hazards.length);
    const count = (k: string) => chunks.filter((c) => c.kind === k).length;
    expect(count('device')).toBe(1);
    expect(count('step')).toBe(S.steps.length);
    expect(count('part')).toBe(S.parts.length);
    expect(count('fastener')).toBe(S.fasteners.length);
    expect(count('hazard')).toBe(S.hazards.length);
  });

  it('uses stable ids and refs', () => {
    expect(new Set(chunks.map((c) => c.id)).size).toBe(chunks.length);
    expect(byId.get('device')).toMatchObject({ kind: 'device', ref: 'device' });
    expect(byId.get('step:4')).toMatchObject({ kind: 'step', ref: '4' });
    expect(byId.get('part:p3')).toMatchObject({ kind: 'part', ref: 'p3' });
    expect(byId.get('fastener:f1')).toMatchObject({ kind: 'fastener', ref: 'f1' });
    expect(byId.get('hazard:0')).toMatchObject({ kind: 'hazard', ref: '0' });
    expect(chunkScene(clone(S)).map((c) => [c.id, c.text])).toEqual(chunks.map((c) => [c.id, c.text]));
  });

  it('writes self-contained text with names, never bare ids', () => {
    for (const c of chunks) {
      expect(c.text.length).toBeGreaterThan(10);
      expect(c.text).not.toMatch(/\b[pf]\d+\b/);
    }
    const s6 = byId.get('step:6')!.text;
    expect(s6).toContain('Step 6 of 9');
    expect(s6).toContain('M.2 SSD');
    expect(s6).toContain('SSD retaining screw');
    expect(s6).toContain('Phillips #0 screw M2 x 3mm');
    expect(s6).toContain('Done when');
    expect(byId.get('step:4')!.text).toContain('Warning:');
    const p1 = byId.get('part:p1')!.text;
    expect(p1).toContain('Bottom panel');
    expect(p1).toContain('8 x Phillips #0 screw');
    expect(p1).toMatch(/steps 2, 3 and 9/);
    expect(byId.get('fastener:f4')!.text).toContain('holds the SSD retaining screw');
    expect(byId.get('device')!.text).toContain(S.device);
    expect(byId.get('device')!.text).toContain('9 steps');
    expect(byId.get('hazard:1')!.text).toMatch(/^Safety hazard: .*swollen/);
  });

  it('handles an empty scene and does not mutate its input', () => {
    const empty: SceneMap = { ...S, parts: [], fasteners: [], steps: [], hazards: [], unsure: [] };
    expect(chunkScene(empty).map((c) => c.id)).toEqual(['device']);
    const s = clone(S);
    chunkScene(s);
    expect(s).toEqual(S);
  });
});

describe('bm25', () => {
  it('tokenizes with stop words removed and light stemming', () => {
    expect(tokenize('How do I unplug the batteries?')).toEqual(['unplug', 'battery']);
    expect(stem('screws')).toBe('screw');
    expect(stem('unplugging')).toBe('unplug');
    expect(stem('boxes')).toBe('box');
  });

  const docs = chunkScene(S).map((c) => c.text);
  const ids = chunkScene(S).map((c) => c.id);
  const bm = new Bm25(docs);
  const top = (q: string) => {
    const s = bm.scores(q);
    return ids[s.indexOf(Math.max(...s))];
  };

  it('returns one normalised 0..1 score per document', () => {
    for (const q of ['battery', 'wireless card', 'what screwdriver do I need', 'zzz qqq', 'the', 'fan fan fan fan']) {
      const s = bm.scores(q);
      expect(s).toHaveLength(docs.length);
      for (const x of s) {
        expect(x).toBeGreaterThanOrEqual(0);
        expect(x).toBeLessThanOrEqual(1);
        expect(Number.isFinite(x)).toBe(true);
      }
    }
  });

  it('scores 0 for no overlap and stop-word-only queries', () => {
    expect(Math.max(...bm.scores('weather tomorrow'))).toBe(0);
    expect(Math.max(...bm.scores('what is the'))).toBe(0);
  });

  it('ranks sensibly', () => {
    expect(top('what does the fan do')).toBe('part:p7');
    expect(top('wireless wi-fi card')).toBe('part:p8');
    expect(top('thermal shield')).toMatch(/part:p6|step:5|fastener:f5/);
    expect(top('plastic clips')).toMatch(/fastener:f3|step:3/);
  });

  it('a partial match of a long query scores lower than a full match', () => {
    const full = Math.max(...bm.scores('cooling fan vent'));
    const partial = Math.max(...bm.scores('cooling serial warranty sticker'));
    expect(full).toBeGreaterThan(partial);
    expect(partial).toBeLessThan(0.5);
  });

  it('works on an empty corpus', () => {
    expect(new Bm25([]).scores('anything')).toEqual([]);
  });
});

// ---------- fake embedder: bag-of-words over a tiny vocabulary ----------
const VOCAB = ['battery', 'fan', 'ssd', 'screw', 'panel', 'wifi', 'static', 'power'];
const vec = (t: string) => {
  const l = t.toLowerCase().replace(/wi-fi/g, 'wifi');
  return l2normalize([...VOCAB.map((w): number => (l.includes(w) ? 1 : 0)), 0.05]);
};
function fakeEmbedder(over: Partial<Embedder> = {}) {
  const e = {
    name: 'fake-embedder',
    init: vi.fn(async () => {}),
    embed: vi.fn(async (texts: string[]) => texts.map(vec)),
    ...over,
  };
  return e;
}

const chunks: Chunk[] = [
  { id: 'part:p1', kind: 'part', ref: 'p1', text: 'Part: Battery. Powers the laptop.' },
  { id: 'part:p2', kind: 'part', ref: 'p2', text: 'Part: Cooling fan. Moves hot air.' },
  { id: 'part:p3', kind: 'part', ref: 'p3', text: 'Part: M.2 SSD. Stores files.' },
  { id: 'hazard:0', kind: 'hazard', ref: '0', text: 'Safety hazard: static can damage parts.' },
];

describe('retriever (bm25 mode)', () => {
  it('works with no embedder', async () => {
    const r = createRetriever();
    await r.index(chunkScene(S));
    expect(r.mode).toBe('bm25');
    const hits = await r.search('what does the fan do', 3);
    expect(hits).toHaveLength(3);
    expect(hits[0].chunk.id).toBe('part:p7');
    expect(hits[0].score).toBeGreaterThan(hits[1].score);
    for (const h of hits) expect(h.score).toBeGreaterThanOrEqual(0);
  });

  it('returns [] for an empty query or an empty index', async () => {
    const r = createRetriever();
    expect(await r.search('battery', 4)).toEqual([]);
    await r.index([]);
    expect(await r.search('battery', 4)).toEqual([]);
    await r.index(chunks);
    expect(await r.search('', 4)).toEqual([]);
    expect(await r.search('   ', 4)).toEqual([]);
  });

  it('replaces the index on re-index and does not mutate input chunks', async () => {
    const r = createRetriever(fakeEmbedder());
    const input = clone(chunks);
    await r.index(input);
    expect(input.every((c) => c.embedding === undefined)).toBe(true);
    await r.index([chunks[1]]);
    const hits = await r.search('battery', 4);
    expect(hits.map((h) => h.chunk.id)).toEqual(['part:p2']);
  });
});

describe('retriever (embeddings mode)', () => {
  it('uses embeddings when the embedder loads, with scores in 0..1', async () => {
    const emb = fakeEmbedder();
    const r = createRetriever(emb, { cosLo: 0, cosHi: 1 });
    await r.index(chunks);
    expect(r.mode).toBe('embeddings');
    expect(emb.init).toHaveBeenCalledTimes(1);
    expect(emb.embed).toHaveBeenCalledWith(chunks.map((c) => c.text), 'document');
    const hits = await r.search('the fan', 4);
    expect(emb.embed).toHaveBeenLastCalledWith(['the fan'], 'query');
    expect(hits[0].chunk.id).toBe('part:p2');
    for (const h of hits) {
      expect(h.score).toBeGreaterThanOrEqual(0);
      expect(h.score).toBeLessThanOrEqual(1);
    }
  });

  it('only embeds chunks that have no embedding yet', async () => {
    const emb = fakeEmbedder();
    const r = createRetriever(emb);
    await r.index([{ ...chunks[0], embedding: vec(chunks[0].text) }, chunks[1]]);
    expect(emb.embed).toHaveBeenCalledWith([chunks[1].text], 'document');
  });

  it('calibration clamps scores to 0..1 even for out-of-range cosines', async () => {
    // Returns vectors whose dot product is far outside [lo, hi] in both directions.
    const emb = fakeEmbedder({
      embed: vi.fn(async (texts: string[], kind: 'query' | 'document') =>
        texts.map((t) => (kind === 'query' ? [5, 0] : t.includes('Battery') ? [5, 0] : [-5, 0]))),
    });
    const r = createRetriever(emb, { cosLo: 0.5, cosHi: 0.8, embedWeight: 1 });
    await r.index(chunks);
    const hits = await r.search('battery', 4);
    expect(hits[0]).toMatchObject({ score: 1 });
    expect(hits[0].chunk.id).toBe('part:p1');
    expect(hits.slice(1).every((h) => h.score === 0)).toBe(true);
  });

  it('a zero-width calibration window does not produce NaN', async () => {
    const r = createRetriever(fakeEmbedder(), { cosLo: 0.5, cosHi: 0.5 });
    await r.index(chunks);
    for (const h of await r.search('fan', 4)) expect(Number.isNaN(h.score)).toBe(false);
  });

  it('falls back to bm25 when init throws (and does not retry init every index)', async () => {
    const emb = fakeEmbedder({ init: vi.fn(async () => { throw new Error('no WebGPU, no wasm'); }) });
    const r = createRetriever(emb);
    await r.index(chunks);
    expect(r.mode).toBe('bm25');
    await r.index(chunks);
    expect(emb.init).toHaveBeenCalledTimes(1);
    expect(emb.embed).not.toHaveBeenCalled();
    const hits = await r.search('cooling fan', 2);
    expect(hits[0].chunk.id).toBe('part:p2');
  });

  it('falls back to bm25 when document embedding throws', async () => {
    const emb = fakeEmbedder({ embed: vi.fn(async () => { throw new Error('OOM'); }) });
    const r = createRetriever(emb);
    await r.index(chunks);
    expect(r.mode).toBe('bm25');
    expect((await r.search('battery', 1))[0].chunk.id).toBe('part:p1');
  });

  it('falls back to bm25 when the embedder returns the wrong number of vectors', async () => {
    const r = createRetriever(fakeEmbedder({ embed: vi.fn(async () => [[1, 0]]) }));
    await r.index(chunks);
    expect(r.mode).toBe('bm25');
  });

  it('falls back to bm25 when query embedding throws, and still answers', async () => {
    const emb = fakeEmbedder({
      embed: vi.fn(async (texts: string[], kind: 'query' | 'document') => {
        if (kind === 'query') throw new Error('device lost');
        return texts.map(vec);
      }),
    });
    const r = createRetriever(emb);
    await r.index(chunks);
    expect(r.mode).toBe('embeddings');
    const hits = await r.search('static', 1);
    expect(r.mode).toBe('bm25');
    expect(hits[0].chunk.id).toBe('hazard:0');
    expect(hits[0].score).toBeGreaterThan(0);
    expect(hits[0].score).toBeLessThanOrEqual(1);
  });
});
