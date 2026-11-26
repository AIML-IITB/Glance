// Small dependency-free BM25 with light stemming.
//
// Score normalisation (per query): score_i = min(1, raw_i / max(maxRaw, SAT * nQueryTerms))
// Raw BM25 is unbounded. Dividing by the max alone makes the best hit always 1.0, hiding weak matches.
// So the divisor is at least a "reference strong match": SAT (2.5) per distinct (non-stop-word) query term.
// A chunk that matches every query term with typical idf (~1.5-3) scores ~0.6-1.0; a chunk matching only
// one rare term of a four-term query scores ~0.2-0.3 (below the 0.35 "look again" threshold); no overlap = 0.
// Short queries (1-2 terms) are the most lenient, which is intended: "battery?" really is a good match.

const STOP = new Set(
  ('a an the and or but if of to in on at by for with from as is are was were be been being do does did i me my we our you your it its ' +
    'this that these those there here what which who whom how when where why can could should would will shall may might must ' +
    'am not no so than then too very just also into out up down over about any some all get got have has had please ' +
    'tell show let want need').split(/\s+/),
);

export function stem(w: string): string {
  if (w.length <= 3) return w;
  if (w.endsWith('ies') && w.length > 4) return w.slice(0, -3) + 'y';
  if (w.endsWith('sses')) return w.slice(0, -2);
  if (w.endsWith('ing') && w.length > 5) w = w.slice(0, -3);
  else if (w.endsWith('ed') && w.length > 4) w = w.slice(0, -2);
  else if (/(x|z|ch|sh|s)es$/.test(w) && w.length > 4) w = w.slice(0, -2);
  else if (w.endsWith('s') && !w.endsWith('ss')) w = w.slice(0, -1);
  // collapse a trailing doubled consonant ("unplugging" -> "unplugg" -> "unplug")
  if (w.length > 3 && /([^aeiou])\1$/.test(w) && !/(ll|ss|zz)$/.test(w)) w = w.slice(0, -1);
  return w;
}

export function tokenize(text: string): string[] {
  return (text.toLowerCase().match(/[a-z0-9]+/g) ?? []).filter((t) => !STOP.has(t)).map(stem);
}

export interface Bm25Options {
  k1?: number;
  b?: number;
  /** Reference raw score per query term that counts as a "strong" match. */
  sat?: number;
}

export class Bm25 {
  private tfs: Map<string, number>[] = [];
  private lens: number[] = [];
  private df = new Map<string, number>();
  private avg = 0;
  private k1: number;
  private b: number;
  private sat: number;

  constructor(docs: string[], opts: Bm25Options = {}) {
    this.k1 = opts.k1 ?? 1.2;
    this.b = opts.b ?? 0.75;
    this.sat = opts.sat ?? 2.5;
    for (const d of docs) {
      const toks = tokenize(d);
      const tf = new Map<string, number>();
      for (const t of toks) tf.set(t, (tf.get(t) ?? 0) + 1);
      for (const t of tf.keys()) this.df.set(t, (this.df.get(t) ?? 0) + 1);
      this.tfs.push(tf);
      this.lens.push(toks.length);
    }
    this.avg = this.lens.reduce((a, b) => a + b, 0) / Math.max(1, this.lens.length);
  }

  /** Normalised 0..1 scores, one per document, in index order. */
  scores(query: string): number[] {
    const q = [...new Set(tokenize(query))];
    const n = this.tfs.length;
    const raw = this.tfs.map((tf, i) => {
      let s = 0;
      for (const t of q) {
        const f = tf.get(t);
        if (!f) continue;
        const df = this.df.get(t)!;
        const idf = Math.log(1 + (n - df + 0.5) / (df + 0.5));
        s += (idf * f * (this.k1 + 1)) / (f + this.k1 * (1 - this.b + (this.b * this.lens[i]) / (this.avg || 1)));
      }
      return s;
    });
    const max = Math.max(0, ...raw);
    if (max === 0) return raw;
    const denom = Math.max(max, this.sat * q.length);
    return raw.map((r) => Math.min(1, r / denom));
  }
}
