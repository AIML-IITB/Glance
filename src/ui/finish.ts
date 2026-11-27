// Last step done: ask whether the repair is finished.
import type { GlanceSession } from '../guide/session';
import type { Ctx } from './ctx';
import { $, el, leave } from './dom';
import { icon } from './icons';

export interface FinishView { el: HTMLElement; destroy(): void }

export function showFinish(ctx: Ctx, session: GlanceSession, onNotYet: (text?: string) => void, onPhoto: () => void, onNew: () => void): FinishView {
  const st = session.state;
  const total = st.scene?.steps.length ?? 0;
  const onDevice = st.turns.filter((t) => t.source === 'on_device').length;
  const dots = Array.from({ length: ctx.maxLooks }, (_, i) => `<span class="${i < st.looks ? 'on' : ''}"></span>`).join('');

  const view = el(`
<section class="screen enter" aria-label="Finish">
  <div class="bg glow" style="--tint-rgb:52, 209, 122"></div>
  <div class="glass finish-top"><span class="cond" style="font-size:20px;font-weight:700;color:#34D17A">${total}<span style="color:#9EA3AA;font-weight:500">/${total}</span></span>
    <span class="segs">${Array.from({ length: total }, () => '<span class="done"></span>').join('')}</span></div>
  <div class="finish-mid">
    <span class="big-check"><span class="halo" style="color:rgba(52,209,122,0.6)"></span><span>${icon('check', 96, 2.4)}</span></span>
    <div data-el="msg"></div>
  </div>
  <div class="finish-actions" data-el="actions"></div>
</section>`);
  const msg = $(view, '[data-el=msg]');
  const actions = $(view, '[data-el=actions]');

  function ask() {
    msg.innerHTML = `<h1 class="fadein"><span style="color:#4FD1E8">Is the repair</span> done?</h1>`;
    actions.innerHTML = `<button class="glass gbtn" type="button" data-act="photo" aria-label="Check with a photo">${icon('camera', 24)}</button>
      <button class="secondary" type="button" data-act="no">Not yet</button>
      <button class="yes" type="button" data-act="yes">${icon('check', 20, 3)}Yes, done</button>`;
    ctx.bus.aiWho = 'device';
    void ctx.speaker.say('Is the repair done?');
  }
  function done() {
    msg.innerHTML = `<h1 class="fadein" style="color:#34D17A">Nice work.</h1>
      <div class="stats fadein">
        <span style="color:#34D17A">${icon('steps', 22)}<b class="cond">${total}/${total}</b></span>
        <span style="color:#FFD21F">${icon('cloud', 22)}<span class="dots" style="height:26px;align-items:center">${dots}</span></span>
        <span style="color:#4FD1E8">${icon('chip', 22)}<b class="cond">${onDevice}</b></span>
      </div>`;
    actions.innerHTML = `<button class="primary" type="button" data-act="new">New repair</button>`;
  }
  function notYet() {
    msg.innerHTML = `<h1 class="fadein" style="font-size:30px;color:#4FD1E8">OK. What's left?</h1>`;
    actions.innerHTML = `<form class="goal-bar lit" style="position:static;flex:1" data-el="form"><span class="sr-only">What is left?</span>
      <input type="text" placeholder="Say or type what's left" enterkeyhint="send" autocomplete="off">
      <span class="mic-wrap"><button class="mic-btn" type="submit" aria-label="Send">${icon('send', 22, 2.4)}</button></span></form>`;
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
  });

  ctx.root.append(view);
  ask();
  return { el: view, destroy: () => leave(view) };
}
