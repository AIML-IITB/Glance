import type { Embedder, Retriever } from '../contracts';
import type { Chunk, Hit } from '../types';
import { Bm25 } from './bm25';

export interface RetrieverOptions {
  /**
   * Raw cosine -> 0..1 calibration: score = clamp((cos - lo) / (hi - lo)).
   * Small sentence embedders put unrelated text at ~0.4-0.6 cosine, so raw cosine can't be compared to a
   * 0.35 threshold. lo = cosine of "unrelated", hi = cosine of "clearly the right chunk". Calibrated on the
   * eval fixture (see eval/rag-eval.test.ts).
   */
  cosLo?: number;
  cosHi?: number;
  /** Weight of the calibrated cosine in the hybrid score (rest is normalised BM25). 1 = embeddings only. */
  embedWeight?: number;
  onProgress?: (p: number) => void;
}

/** Per-model calibration (see eval/rag-eval.test.ts). Unknown models get a middle-of-the-road default. */
export function calibrationFor(model: string): { lo: number; hi: number } {
  if (/bge-small/i.test(model)) return { lo: 0.55, hi: 0.8 };
  if (/minilm/i.test(model)) return { lo: 0.3, hi: 0.65 };
  if (/embeddinggemma/i.test(model)) return { lo: 0.4, hi: 0.75 };
  return { lo: 0.45, hi: 0.8 };
}
export const DEFAULT_EMBED_WEIGHT = 0.7;

const clamp01 = (x: number) => Math.max(0, Math.min(1, x));

export function dot(a: number[], b: number[]): number {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i] * b[i];
  return s;
}

/**
 * Embeddings + BM25 hybrid when the embedder loads, pure BM25 otherwise. `mode` is 'embeddings' only
 * when query vectors are really used. Scores are comparable to the 0.35 low-score threshold in both modes.
 */
export function createRetriever(embedder?: Embedder, opts: RetrieverOptions = {}): Retriever {
  const cal0 = calibrationFor(embedder?.name ?? "");
  const lo = opts.cosLo ?? cal0.lo;
  // Guard against a zero-width calibration window (division by zero -> NaN scores).
  const hi = Math.max(opts.cosHi ?? cal0.hi, lo + 1e-6);
  const w = opts.embedWeight ?? DEFAULT_EMBED_WEIGHT;
  let chunks: Chunk[] = [];
  let bm25 = new Bm25([]);
  let ready: Promise<boolean> | null = null;
  let mode: 'embeddings' | 'bm25' = 'bm25';

  const ensureReady = () => {
    if (!embedder) return Promise.resolve(false);
    ready ??= embedder.init(opts.onProgress).then(
      () => true,
      () => false,
    );
    return ready;
  };

  const self: Retriever = {
    get mode() {
      return mode;
    },
    async index(next) {
      chunks = next.map((c) => ({ ...c }));
      bm25 = new Bm25(chunks.map((c) => c.text));
      mode = 'bm25';
      if (!(await ensureReady())) return;
      try {
        const todo = chunks.filter((c) => !c.embedding);
        if (todo.length) {
          const vecs = await embedder!.embed(
            todo.map((c) => c.text),
            'document',
          );
          if (vecs.length !== todo.length) throw new Error('embedder returned wrong number of vectors');
          todo.forEach((c, i) => (c.embedding = vecs[i]));
        }
        mode = 'embeddings';
      } catch {
        mode = 'bm25';
      }
    },
    async search(query, k) {
      if (!chunks.length || !query.trim()) return [];
      const lex = bm25.scores(query);
      let scores = lex;
      if (mode === 'embeddings') {
        try {
          const [q] = await embedder!.embed([query], 'query');
          scores = chunks.map((c, i) => {
            const cal = c.embedding ? clamp01((dot(q, c.embedding) - lo) / (hi - lo)) : 0;
            return w * cal + (1 - w) * lex[i];
          });
        } catch {
          mode = 'bm25';
          scores = lex;
        }
      }
      const hits: Hit[] = chunks.map((chunk, i) => ({ chunk, score: scores[i] }));
      return hits.sort((a, b) => b.score - a.score).slice(0, k);
    },
  };
  return self;
}
