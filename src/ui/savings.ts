// Hybrid savings, this session: what Glance really sent to the cloud vs a cloud-only assistant that sends a photo
// with every reply (src/ui/meter.ts, ported from Apratim's branch). Shown full screen from the log and the finish
// screen, set as a ruled table like the rest of the manual.
import type { Ctx } from './ctx';
import { el, esc } from './dom';
import { icon } from './icons';
import { PRICE_SOURCE, type Summary } from './meter';

const n0 = (n: number) => Math.round(n).toLocaleString('en-US');
const usd = (n: number) => (Math.abs(n) < 0.01 ? `$${n.toFixed(4)}` : `$${n.toFixed(2)}`);
const secs = (ms: number) => (ms < 60_000 ? `${(ms / 1000).toFixed(1)} s` : `${(ms / 60_000).toFixed(1)} min`);
const bytes = (b: number) => (b < 1024 * 1024 ? `${Math.round(b / 1024)} KB` : `${(b / 1024 / 1024).toFixed(1)} MB`);

/** The headline numbers and the comparison table (no outer frame). */
export function savingsHtml(s: Summary): string {
  if (!s.actual.calls && !s.localTurns) return '<p class="sv-foot">Numbers appear once you start talking to Glance.</p>';
  const big = (v: string, label: string, title: string) => `<span title="${esc(title)}"><b>${esc(v)}</b><small>${esc(label)}</small></span>`;
  const row = (label: string, a: string, b: string) => `<tr><th>${esc(label)}</th><td>${esc(a)}</td><td>${esc(b)}</td></tr>`;
  const per = s.measured ? "measured from this session's looks" : 'estimated until the first look is measured';
  return `<div class="stats sv-bigs">
      ${big(`${Math.max(0, Math.round(s.saved.tokensPct))}%`, 'Fewer cloud tokens', `${n0(s.saved.tokens)} tokens not sent to the cloud`)}
      ${big(n0(s.saved.photos), 'Photos kept on device', 'A cloud-only assistant sends a photo with every reply')}
      ${big(secs(s.saved.ms), 'Less waiting', 'Cloud-only wait minus the real cloud and on-device time')}
      ${big(usd(s.saved.usdPer1000), 'Saved per 1,000 jobs', `Saved this session: ${usd(s.saved.usd)}`)}
    </div>
    <table class="sv-table">
      <thead><tr><th></th><th>Glance</th><th>Cloud-only</th></tr></thead>
      <tbody>
        ${row('Replies on this device', `${n0(s.localTurns)} (${n0(s.nanoTurns)} Nano, ${n0(s.rulesTurns)} instant)`, '0')}
        ${row('Cloud calls', n0(s.actual.calls), n0(s.cloudOnly.calls))}
        ${row('Cloud tokens', n0(s.actual.inTok + s.actual.outTok), n0(s.cloudOnly.inTok + s.cloudOnly.outTok))}
        ${row('Cost', usd(s.actual.usd), usd(s.cloudOnly.usd))}
        ${row('Uploaded', bytes(s.actual.bytesUp), bytes(s.cloudOnly.bytesUp))}
        ${row('Waiting on the cloud', secs(s.actual.ms), secs(s.cloudOnly.ms))}
      </tbody>
    </table>
    <p class="sv-foot">Cloud-only means every reply sends a photo and the question to ${esc(s.price.label)}, ${per}.
      Prices: $${s.price.input.toFixed(2)} input and $${s.price.output.toFixed(2)} output per 1M tokens (${esc(PRICE_SOURCE)}).
      Cloud tokens are counted by the API; on-device tokens are estimated at 4 characters per token.</p>`;
}

/** Full-screen "Hybrid savings" sheet on top of `host`; it updates while open. */
export function openSavings(ctx: Ctx, host: HTMLElement): void {
  host.querySelector('.fullscreen.savings')?.remove();
  const o = el(`<section class="fullscreen savings" aria-label="Hybrid savings"><div class="head"><b>${icon('cloud', 22)}Hybrid savings</b>
    <button class="gbtn" type="button" data-act="close-savings" aria-label="Close savings">${icon('close', 20)}</button></div>
    <p class="label sv-kick">This session · Glance vs a cloud-only assistant</p>
    <div class="list sv-body" data-el="body"></div></section>`);
  const body = o.querySelector<HTMLElement>('[data-el=body]')!;
  const paint = () => { body.innerHTML = savingsHtml(ctx.meter.summary(ctx.priceModel)); };
  paint();
  const off = ctx.meter.onChange(paint);
  o.addEventListener('click', (e) => {
    if (!(e.target as HTMLElement).closest('[data-act=close-savings]')) return;
    off();
    o.remove();
  });
  host.append(o);
}
