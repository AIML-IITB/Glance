import { describe, expect, it, vi } from 'vitest';
import scene from './fixtures/scene.json';
import { chunkScene } from '../src/rag/chunk';
import { Bm25, stem, tokenize } from '../src/rag/bm25';
import { createRetriever, calibrationFor } from '../src/rag/retriever';
import { defaultPrefixes, l2normalize } from '../src/rag/embedder';
import type { Embedder } from '../src/contracts';
import type { SceneMap } from '../src/types';

const S = scene as unknown as SceneMap;

describe('chunkScene', () => {
  const chunks = chunkScene(S);
  it('makes one chunk per step, part, fastener, hazard, plus device', () => {
    expect(chunks).toHaveLength(1 + S.steps.length + S.parts.length + S.fasteners.length + S.hazards.length);
    expect(new Set(chunks.map((c) => c.id)).size).toBe(chunks.length);
  });
  it('uses names, never bare ids', () => {
    const step = chunks.find((c) => c.kind === 'step' && S.steps[Number(c.ref) - 1].partIds.length)!;
    const s = S.steps[Number(step.ref) - 1];
    for (const id of s.partIds) expect(step.text).toContain(S.parts.find((p) => p.id === id)!.name);
    expect(chunks.every((c) => !/\b[pf]\d+\b/.test(c.text))).toBe(true);
  });
});

describe('bm25', () => {
  it('stems simple forms', () => {
    expect(stem('screws')).toBe('screw');
    expect(stem('unplugging')).toBe('unplug');
    expect(tokenize('Where is the battery?')).toEqual(['battery']);
  });
  it('ranks the matching doc first and scores 0..1', () => {
    const b = new Bm25(['remove the battery connector', 'lift the SSD out', 'the fan spins']);
    const s = b.scores('battery connector');
    expect(s[0]).toBeGreaterThan(s[1]);
    expect(s.every((x) => x >= 0 && x <= 1)).toBe(true);
  });
  it('a weak single-term match stays below the 0.35 threshold', () => {
    const b = new Bm25(chunkScene(S).map((c) => c.text));
    expect(Math.max(...b.scores('purple elephant trombone fan'))).toBeLessThan(0.35);
  });
  it('a query of only stop words scores 0', () => {
    const b = new Bm25(['remove the battery']);
    expect(b.scores('what is this')).toEqual([0]);
  });
});

// Fake embedder: one dimension per keyword, so similarity is predictable.
const KEYS = ['battery', 'ssd', 'screw', 'fan'];
const fakeEmbedder = (over: Partial<Embedder> = {}): Embedder => ({
  name: 'fake',
  init: vi.fn(async () => {}),
  embed: vi.fn(async (texts: string[]) =>
    texts.map((t) => l2normalize(KEYS.map((k) => (t.toLowerCase().includes(k) ? 1 : 0) as number).concat([0.01])))),
  ...over,
});

describe('retriever', () => {
  const chunks = chunkScene(S);
  it('uses embeddings when the embedder loads', async () => {
    const r = createRetriever(fakeEmbedder(), { cosLo: 0, cosHi: 1 });
    await r.index(chunks);
    expect(r.mode).toBe('embeddings');
    const hits = await r.search('battery', 4);
    expect(hits).toHaveLength(4);
    expect(hits[0].chunk.text.toLowerCase()).toContain('battery');
  });
  it('falls back to bm25 when the embedder cannot load', async () => {
    const r = createRetriever(fakeEmbedder({ init: vi.fn(async () => { throw new Error('no wasm'); }) }));
    await r.index(chunks);
    expect(r.mode).toBe('bm25');
    expect((await r.search('battery connector', 3))[0].chunk.text).toMatch(/battery/i);
  });
  it('falls back to bm25 when embedding a query fails', async () => {
    const e = fakeEmbedder();
    const r = createRetriever(e);
    await r.index(chunks);
    (e.embed as any).mockRejectedValueOnce(new Error('gpu lost'));
    const hits = await r.search('battery', 2);
    expect(r.mode).toBe('bm25');
    expect(hits).toHaveLength(2);
  });
  it('re-index replaces the old chunks', async () => {
    const r = createRetriever();
    await r.index(chunks);
    await r.index([{ id: 'x', kind: 'part', ref: 'x', text: 'Part: Hinge cover.' }]);
    expect((await r.search('hinge', 4)).map((h) => h.chunk.id)).toEqual(['x']);
  });
  it('empty query or empty index returns no hits', async () => {
    const r = createRetriever();
    expect(await r.search('battery', 4)).toEqual([]);
    await r.index(chunks);
    expect(await r.search('   ', 4)).toEqual([]);
  });
  it('does not mutate the caller\'s chunks', async () => {
    const r = createRetriever(fakeEmbedder());
    const mine = chunkScene(S);
    await r.index(mine);
    expect(mine.every((c) => c.embedding === undefined)).toBe(true);
  });
});

describe('embedder helpers', () => {
  it('knows the prefixes and calibration for the default model', () => {
    expect(defaultPrefixes('Xenova/bge-small-en-v1.5').query).toMatch(/Represent this sentence/);
    expect(calibrationFor('Xenova/bge-small-en-v1.5')).toEqual({ lo: 0.55, hi: 0.8 });
  });
});

describe('cloud teaches the device', () => {
  it('turns notes into searchable chunks, merges newer answers, and puts them on the job sheet', async () => {
    const { parseNotes } = await import('../src/scene/look');
    const { chunkScene } = await import('../src/rag/chunk');
    const { mergeUpdate } = await import('../src/scene/merge');
    const { buildSheet } = await import('../src/guide/prompt');
    const notes = parseNotes([{ q: 'What screwdriver?', a: 'A Phillips number zero.' }, { q: 'what screwdriver?', a: 'dup' }, { q: '', a: 'x' }, { q: 'Where is the battery?', a: 'Under the trackpad.' }]);
    expect(notes).toEqual([{ q: 'What screwdriver?', a: 'A Phillips number zero.' }, { q: 'Where is the battery?', a: 'Under the trackpad.' }]);
    const scene = { id: 's', goal: 'g', device: 'laptop', parts: [], fasteners: [], steps: [{ n: 1, instruction: 'Shut it down', partIds: [], fastenerIds: [], doneWhen: 'off' }], hazards: [], unsure: [], notes, version: 1, createdAt: 0 };
    const noteChunks = chunkScene(scene).filter((c) => c.kind === 'note');
    expect(noteChunks.map((c) => c.text)).toEqual(['Question: What screwdriver? Answer: A Phillips number zero.', 'Question: Where is the battery? Answer: Under the trackpad.']);
    const merged = mergeUpdate(scene, { answer: 'ok', addParts: [], updateParts: [], addFasteners: [], steps: [], unsure: [], notes: [{ q: 'WHERE IS THE BATTERY?', a: 'Next to the fan.' }] });
    expect(merged.notes).toEqual([{ q: 'What screwdriver?', a: 'A Phillips number zero.' }, { q: 'WHERE IS THE BATTERY?', a: 'Next to the fan.' }]);
    const sheet = buildSheet(merged);
    expect(sheet).toContain('1. Shut it down');
    expect(sheet).toContain('Q: What screwdriver? A: A Phillips number zero.');
  });
});
