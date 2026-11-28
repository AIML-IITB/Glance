// Last step done: ask whether the repair is finished.
import type { GlanceSession } from '../guide/session';
import type { Ctx } from './ctx';
import { $, el, leave } from './dom';
import { icon } from './icons';
import { openSavings } from './savings';

export interface FinishView { el: HTMLElement; destroy(): void }

export function showFinish(ctx: Ctx, session: GlanceSession, onNotYet: (text?: string) => void, onPhoto: () => void, onNew: () => void): FinishView {
  const st = session.state;
  const total = st.scene?.steps.length ?? 0;
  const onDevice = st.turns.filter((t) => t.source === 'on_device').length;
  const dots = Array.from({ length: ctx.maxLooks }, (_, i) => `<span class="${i < st.looks ? 'on' : ''}"></span>`).join('');

  const view = el(`
<section class="screen enter" aria-label="Finish">
  <div class="finish-top"><span class="n">${String(total).padStart(2, '0')}<small>/${String(total).padStart(2, '0')}</small></span>
    <span class="segs">${Array.from({ length: total }, () => '<span class="done"></span>').join('')}</span></div>
  <div class="finish-mid">
    <span class="big-check"><span class="halo"></span><span>${icon('check', 44)}</span></span>
    <div data-el="msg"></div>
  </div>
  <div class="finish-actions" data-el="actions"></div>
</section>`);
  const msg = $(view, '[data-el=msg]');
  const actions = $(view, '[data-el=actions]');

  function ask() {
    msg.innerHTML = `<h1 class="fadein"><span class="q">Is the job</span> done?</h1>`;
    actions.innerHTML = `<button class="gbtn" type="button" data-act="photo" aria-label="Check with a photo">${icon('camera', 24)}</button>
      <button class="secondary" type="button" data-act="no">Not yet</button>
      <button class="yes" type="button" data-act="yes">${icon('check', 20, 3)}Yes, done</button>`;
    ctx.bus.aiWho = 'device';
    void ctx.speaker.say('Is the repair done?');
  }
  function done() {
    msg.innerHTML = `<h1 class="fadein ok">Nice work.</h1>
      <div class="stats fadein">
        <span><b>${total}/${total}</b><small>Steps done</small></span>
        <span><span class="dots">${dots}</span><small>Cloud looks</small></span>
        <span><b>${onDevice}</b><small>Answers on device</small></span>
      </div>`;
    actions.innerHTML = `<button class="secondary" type="button" data-act="savings">${icon('cloud', 18)}Hybrid savings</button>
      <button class="primary" type="button" data-act="new">New repair</button>`;
  }
  function notYet() {
    msg.innerHTML = `<h1 class="fadein">OK. <span class="q">What's left?</span></h1>`;
    actions.innerHTML = `<form class="goal-bar lit" data-el="form"><span class="sr-only">What is left?</span>
      <input type="text" placeholder="Say or type what's left" enterkeyhint="send" autocomplete="off">
      <button class="goal-send" type="submit" aria-label="Send">${icon('send', 22, 2.4)}</button></form>`;
    const form = $(view, '[data-el=form]');
    const input = $<HTMLInputElement>(form, 'input');
    input.focus();
    form.addEventListener('submit', (e) => { e.preventDefault(); onNotYet(input.value.trim() || undefined); });
  }

  view.addEventListener('click', (e) => {
    const act = (e.target as HTMLElement).closest<HTMLElement>('[data-act]')?.dataset.act;
    if (act === 'yes') done();
    if (act === 'no') notYet();
    if (act === 'photo') onPhoto();
    if (act === 'new') onNew();
    if (act === 'savings') openSavings(ctx, view);
  });

  ctx.root.append(view);
  ask();
  return { el: view, destroy: () => leave(view) };
}
