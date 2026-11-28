import { describe, expect, it } from 'vitest';
import { Meter, metered, priceFor } from '../src/ui/meter';
import type { ModelLike } from '../src/contracts';

const fake = (text: string, extra: Record<string, unknown> = {}): ModelLike => ({
  generateContent: async () => ({ response: { text: () => text, ...extra } }),
});

describe('priceFor', () => {
  it('knows Flash-Lite and marks unknown models as assumed', () => {
    expect(priceFor('gemini-3.5-flash-lite')).toMatchObject({ input: 0.3, output: 2.5, assumed: false });
    expect(priceFor('some-new-model')).toMatchObject({ input: 0.3, assumed: true });
  });
});

describe('Meter.summary', () => {
  it('is empty at the start', () => {
    const s = new Meter().summary('gemini-3.5-flash-lite');
    expect(s.actual.calls).toBe(0);
    expect(s.localTurns).toBe(0);
    expect(s.saved.tokens).toBe(0);
    expect(s.measured).toBe(false);
  });

  it('cloud-only adds one measured look per on-device reply', () => {
    const m = new Meter();
    m.addCloud({ kind: 'look', inTok: 2000, outTok: 600, ms: 4000, bytesUp: 100_000 });
    m.addCloud({ kind: 'look', inTok: 1000, outTok: 200, ms: 2000, bytesUp: 50_000 });
    for (let i = 0; i < 10; i++) m.addLocal({ kind: 'nano', inTok: 700, outTok: 40, ms: 1000 });
    m.addLocal({ kind: 'rules', inTok: 1, outTok: 5, ms: 2 });
    const s = m.summary('gemini-3.5-flash-lite');

    expect(s.measured).toBe(true);
    expect(s.actual).toMatchObject({ calls: 2, inTok: 3000, outTok: 800, photos: 2, bytesUp: 150_000, ms: 6000 });
    // 11 local replies, each costed as an average look (1,500 tokens in, 75 KB, 3 s) plus its own reply.
    expect(s.cloudOnly).toMatchObject({ calls: 13, inTok: 3000 + 11 * 1500, outTok: 800 + 10 * 40 + 5, photos: 13, bytesUp: 150_000 + 11 * 75_000, ms: 6000 + 11 * 3000 });
    expect(s.saved.photos).toBe(11);
    expect(s.saved.calls).toBe(11);
    expect(s.saved.tokens).toBe(11 * 1500 + 405);
    expect(s.saved.tokensPct).toBeGreaterThan(80);
    expect(s.actual.usd).toBeCloseTo((3000 * 0.3 + 800 * 2.5) / 1e6, 10);
    expect(s.saved.usdPer1000).toBeCloseTo(s.saved.usd * 1000, 10);
    expect(s.saved.ms).toBe(11 * 3000 - (10 * 1000 + 2));
    expect(s.nanoTurns).toBe(10);
    expect(s.rulesTurns).toBe(1);
  });

  it('uses an estimate before any look is measured', () => {
    const m = new Meter();
    m.addLocal({ kind: 'nano', inTok: 500, outTok: 30, ms: 900 });
    const s = m.summary('gemini-3.5-flash-lite');
    expect(s.measured).toBe(false);
    expect(s.cloudOnly.inTok).toBeGreaterThan(1500);
  });

  it('reset clears and notifies', () => {
    const m = new Meter();
    let n = 0;
    m.onChange(() => n++);
    m.addLocal({ kind: 'nano', inTok: 1, outTok: 1, ms: 1 });
    m.reset();
    expect(n).toBe(2);
    expect(m.summary('x').localTurns).toBe(0);
  });
});

describe('metered', () => {
  it('records cloud usageMetadata and the photo bytes for a look', async () => {
    const m = new Meter();
    const model = metered(fake('{"a":1}', { usageMetadata: { promptTokenCount: 1800, candidatesTokenCount: 300, thoughtsTokenCount: 50 } }), 'look', m);
    const base64 = 'A'.repeat(4000);
    await model.generateContent([{ inlineData: { mimeType: 'image/jpeg', data: base64 } }, { text: 'prompt' }]);
    expect(m.cloud).toHaveLength(1);
    expect(m.cloud[0]).toMatchObject({ kind: 'look', inTok: 1800, outTok: 350, bytesUp: 3000 + 'prompt'.length });
  });

  it('counts an on-device guide reply as local, and a cloud fallback as a cloud call', async () => {
    const m = new Meter();
    await metered(fake('{"action":"answer","say":"Use a Phillips zero."}', { inferenceSource: 'on_device' }), 'guide', m).generateContent('x'.repeat(2000));
    expect(m.local).toHaveLength(1);
    expect(m.local[0]).toMatchObject({ kind: 'nano', inTok: 500 });
    expect(m.cloud).toHaveLength(0);

    await metered(fake('{}', { inferenceSource: 'in_cloud', usageMetadata: { promptTokenCount: 900, candidatesTokenCount: 20 } }), 'guide', m).generateContent('q');
    expect(m.cloud[0]).toMatchObject({ kind: 'guide', inTok: 900, outTok: 20 });
  });

  it('passes the response through unchanged', async () => {
    const res = await metered(fake('hello', { inferenceSource: 'on_device' }), 'guide', new Meter()).generateContent('q');
    expect(res.response.text()).toBe('hello');
    expect(res.response.inferenceSource).toBe('on_device');
  });
});
