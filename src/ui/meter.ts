// Hybrid savings meter: what this session really used in the cloud, and what a cloud-only assistant
// (one photo plus the question to the cloud on every reply) would have used for the same conversation.
// Cloud numbers are measured (usageMetadata, request size, wall time); the cloud-only baseline reuses this
// session's own measured looks, so it scales with the real photo and scene size.
import type { ModelLike, ModelPart } from '../contracts';

export interface Price {
  /** USD per 1M input tokens (text and image). */
  input: number;
  /** USD per 1M output tokens (thinking included). */
  output: number;
  label: string;
}

/** Paid-tier standard prices from Google's Gemini API pricing page, checked 27 Nov 2026. */
export const PRICES: Record<string, Price> = {
  'gemini-3.5-flash-lite': { input: 0.3, output: 2.5, label: 'gemini-3.5-flash-lite' },
  'gemini-3.8-flash': { input: 0.75, output: 3.75, label: 'gemini-3.8-flash (price until 31 Dec 2026)' },
};
export const PRICE_SOURCE = 'Google Gemini API pricing, paid tier, checked 27 Nov 2026';

export function priceFor(model: string): Price & { assumed: boolean } {
  const p = PRICES[model];
  return p ? { ...p, assumed: false } : { ...PRICES['gemini-3.5-flash-lite'], label: `${model} (priced as Flash-Lite)`, assumed: true };
}

/** Fallbacks before any cloud call has been measured: one 1280x720 photo (~1,548 tokens by the crop-unit rule) plus a prompt. */
const FALLBACK_LOOK = { inTok: 2200, ms: 4000, bytesUp: 120_000 };

/** 'locate' = the small boxes call on a photo already sent: counted in cost and calls, not as another photo. */
export interface CloudCall { kind: 'look' | 'guide' | 'locate'; inTok: number; outTok: number; ms: number; bytesUp: number }
export interface LocalTurn { kind: 'nano' | 'rules'; inTok: number; outTok: number; ms: number }

export interface Totals { calls: number; inTok: number; outTok: number; usd: number; ms: number; bytesUp: number; photos: number }

export interface Summary {
  actual: Totals;
  cloudOnly: Totals;
  localTurns: number;
  nanoTurns: number;
  rulesTurns: number;
  localMs: number;
  saved: { tokens: number; tokensPct: number; usd: number; usdPer1000: number; ms: number; bytesUp: number; photos: number; calls: number };
  price: Price & { assumed: boolean };
  measured: boolean;
}

const tok = (chars: number) => Math.max(1, Math.round(chars / 4));
const cost = (inTok: number, outTok: number, p: Price) => (inTok * p.input + outTok * p.output) / 1e6;
const zero = (): Totals => ({ calls: 0, inTok: 0, outTok: 0, usd: 0, ms: 0, bytesUp: 0, photos: 0 });

export class Meter {
  cloud: CloudCall[] = [];
  local: LocalTurn[] = [];
  private listeners = new Set<() => void>();

  onChange(cb: () => void) { this.listeners.add(cb); return () => this.listeners.delete(cb); }
  private changed() { this.listeners.forEach((l) => l()); }
  reset() { this.cloud = []; this.local = []; this.changed(); }
  addCloud(c: CloudCall) { this.cloud.push(c); this.changed(); }
  addLocal(l: LocalTurn) { this.local.push(l); this.changed(); }

  summary(model: string): Summary {
    const price = priceFor(model);
    const actual = zero();
    for (const c of this.cloud) {
      actual.calls++;
      actual.inTok += c.inTok;
      actual.outTok += c.outTok;
      actual.ms += c.ms;
      actual.bytesUp += c.bytesUp;
      if (c.kind === 'look') actual.photos++;
    }
    actual.usd = cost(actual.inTok, actual.outTok, price);

    // One "cloud-only reply" = a measured look: a photo plus context in, a reply out, the same wait.
    const looks = this.cloud.filter((c) => c.kind === 'look');
    const measured = looks.length > 0;
    const avg = (f: (c: CloudCall) => number) => (measured ? looks.reduce((s, c) => s + f(c), 0) / looks.length : 0);
    const perReply = measured
      ? { inTok: avg((c) => c.inTok), ms: avg((c) => c.ms), bytesUp: avg((c) => c.bytesUp) }
      : { inTok: FALLBACK_LOOK.inTok, ms: FALLBACK_LOOK.ms, bytesUp: FALLBACK_LOOK.bytesUp };

    // Cloud-only: the same looks, plus every reply Glance gave on the device (Nano or instant rules) sent to the cloud with a photo.
    const cloudOnly = { ...actual };
    for (const l of this.local) {
      cloudOnly.calls++;
      cloudOnly.inTok += perReply.inTok;
      cloudOnly.outTok += l.outTok;
      cloudOnly.ms += perReply.ms;
      cloudOnly.bytesUp += perReply.bytesUp;
      cloudOnly.photos++;
    }
    cloudOnly.inTok = Math.round(cloudOnly.inTok);
    cloudOnly.bytesUp = Math.round(cloudOnly.bytesUp);
    cloudOnly.ms = Math.round(cloudOnly.ms);
    cloudOnly.usd = cost(cloudOnly.inTok, cloudOnly.outTok, price);

    const tokens = cloudOnly.inTok + cloudOnly.outTok - (actual.inTok + actual.outTok);
    const usd = cloudOnly.usd - actual.usd;
    return {
      actual,
      cloudOnly,
      localTurns: this.local.length,
      nanoTurns: this.local.filter((l) => l.kind === 'nano').length,
      rulesTurns: this.local.filter((l) => l.kind === 'rules').length,
      localMs: this.local.reduce((s, l) => s + l.ms, 0),
      saved: {
        tokens,
        tokensPct: cloudOnly.inTok + cloudOnly.outTok ? (tokens / (cloudOnly.inTok + cloudOnly.outTok)) * 100 : 0,
        usd,
        usdPer1000: usd * 1000,
        ms: Math.max(0, cloudOnly.ms - actual.ms - this.local.reduce((s, l) => s + l.ms, 0)),
        bytesUp: cloudOnly.bytesUp - actual.bytesUp,
        photos: cloudOnly.photos - actual.photos,
        calls: cloudOnly.calls - actual.calls,
      },
      price,
      measured,
    };
  }
}

// ---------- measuring wrappers ----------

type Usage = { promptTokenCount?: number; candidatesTokenCount?: number; thoughtsTokenCount?: number };

function requestStats(req: string | ModelPart[]): { chars: number; bytesUp: number } {
  if (typeof req === 'string') return { chars: req.length, bytesUp: req.length };
  let chars = 0;
  let bytesUp = 0;
  for (const p of req) {
    if (typeof p === 'string') { chars += p.length; bytesUp += p.length; }
    else if ('text' in p) { chars += p.text.length; bytesUp += p.text.length; }
    else if ('inlineData' in p) bytesUp += Math.round((p.inlineData.data.length * 3) / 4);
  }
  return { chars, bytesUp };
}

/**
 * Wraps a model so every call is measured. Cloud calls use the real usageMetadata; on-device guide replies
 * (inferenceSource 'on_device') are counted as local turns with a character-based token estimate.
 */
export function metered(model: ModelLike, kind: CloudCall['kind'], meter: Meter): ModelLike {
  return {
    async generateContent(req) {
      const t0 = performance.now();
      const res = await model.generateContent(req);
      const ms = Math.round(performance.now() - t0);
      const r = res.response as typeof res.response & { usageMetadata?: Usage };
      const { chars, bytesUp } = requestStats(req);
      let text = '';
      try { text = r.text(); } catch { /* counted as empty */ }
      if (kind === 'guide' && r.inferenceSource !== 'in_cloud') {
        meter.addLocal({ kind: 'nano', inTok: tok(chars), outTok: tok(text.length), ms });
      } else {
        const u = r.usageMetadata ?? {};
        meter.addCloud({
          kind,
          inTok: u.promptTokenCount ?? tok(chars),
          outTok: (u.candidatesTokenCount ?? tok(text.length)) + (u.thoughtsTokenCount ?? 0),
          ms,
          bytesUp,
        });
      }
      return res;
    },
  };
}
