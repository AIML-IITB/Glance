// On-device embeddings via Transformers.js (WebGPU if available, else WASM).
import type { Embedder } from '../contracts';
import { webGpuUsable } from '../gpu';

export interface EmbedderOptions {
  model?: string;
  /** 'webgpu' | 'wasm' | 'cpu'. Default: webgpu if available else wasm (browser) / cpu (node). */
  device?: string;
  dtype?: string;
  queryPrefix?: string;
  documentPrefix?: string;
}

export const DEFAULT_MODEL = 'Xenova/bge-small-en-v1.5';

export function defaultPrefixes(model: string): { query: string; document: string } {
  if (/bge-.*-en/i.test(model))
    return { query: 'Represent this sentence for searching relevant passages: ', document: '' };
  if (/embeddinggemma/i.test(model))
    return { query: 'task: search result | query: ', document: 'title: none | text: ' };
  if (/e5/i.test(model)) return { query: 'query: ', document: 'passage: ' };
  return { query: '', document: '' };
}

export function l2normalize(v: ArrayLike<number>): number[] {
  let s = 0;
  for (let i = 0; i < v.length; i++) s += v[i] * v[i];
  const n = Math.sqrt(s) || 1;
  return Array.from({ length: v.length }, (_, i) => v[i] / n);
}

export function createEmbedder(opts: EmbedderOptions = {}): Embedder {
  const model = opts.model ?? DEFAULT_MODEL;
  const def = defaultPrefixes(model);
  const pre = { query: opts.queryPrefix ?? def.query, document: opts.documentPrefix ?? def.document };
  const pooling = /bge/i.test(model) ? 'cls' : 'mean';
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let extractor: any = null;
  let loading: Promise<void> | null = null;

  async function load(onProgress?: (p: number) => void) {
    const tf = await import('@huggingface/transformers');
    const isBrowser = typeof window !== 'undefined' && typeof navigator !== 'undefined';
    const hasGpu = isBrowser && (await webGpuUsable());
    const device = opts.device ?? (hasGpu ? 'webgpu' : isBrowser ? 'wasm' : 'cpu');
    const files = new Map<string, { loaded: number; total: number }>();
    const progress_callback = (e: { status?: string; file?: string; loaded?: number; total?: number }) => {
      if (e?.status === 'progress' && e.file && e.total) {
        files.set(e.file, { loaded: e.loaded ?? 0, total: e.total });
        let l = 0;
        let t = 0;
        for (const f of files.values()) {
          l += f.loaded;
          t += f.total;
        }
        onProgress?.(Math.min(1, l / t));
      }
    };
    const make = (dev: string) =>
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (tf.pipeline as any)('feature-extraction', model, {
        device: dev,
        dtype: opts.dtype ?? (dev === 'webgpu' ? 'fp32' : 'q8'),
        progress_callback,
      });
    try {
      extractor = await make(device);
    } catch (e) {
      if (device !== 'webgpu') throw e;
      extractor = await make('wasm');
    }
    onProgress?.(1);
  }

  return {
    name: model,
    async init(onProgress) {
      if (extractor) return;
      loading ??= load(onProgress).catch((e) => {
        loading = null;
        throw e;
      });
      await loading;
    },
    async embed(texts, kind) {
      if (!extractor) await this.init();
      const prefix = kind === 'query' ? pre.query : pre.document;
      const out: number[][] = [];
      for (let i = 0; i < texts.length; i += 16) {
        const batch = texts.slice(i, i + 16).map((t) => prefix + t);
        const t = await extractor(batch, { pooling, normalize: true });
        const [rows, dim] = t.dims as number[];
        const data = t.data as Float32Array;
        for (let r = 0; r < rows; r++) out.push(l2normalize(data.subarray(r * dim, (r + 1) * dim)));
      }
      return out;
    },
  };
}
