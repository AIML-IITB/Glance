// First screen on launch: what Glance does, and one Start button. Set like the title page of a manual.
// The tap on Start also unlocks audio (the voice can't play before a tap) and starts the Gemini Nano download,
// which Chrome only allows from a user gesture. "Start over" later goes straight to the camera, not here.
import type { Ctx } from './ctx';
import { $, el, leave } from './dom';
import { icon, mark } from './icons';

export interface StartView { el: HTMLElement; destroy(): void }

export function showStart(ctx: Ctx, onStart: () => void): StartView {
  const view = el(`
<section class="screen enter start" aria-label="Welcome to Glance">
  <header class="start-head">
    <span class="brand">${mark(26)}<span class="wordmark">glance</span></span>
    <span class="label">Hands-free repair guide</span>
  </header>
  <div class="start-mid">
    <h1 class="start-title fadein">Hands-free help for hands-on <em>work.</em></h1>
    <ol class="start-steps">
      <li class="fadein" style="animation-delay:60ms"><span class="n">01</span><span><b>Take one photo</b><span class="d">and say what you want to do.</span></span><span class="who" data-who="user" style="--tint:var(--you)"><i class="dot"></i>You</span></li>
      <li class="fadein" style="animation-delay:120ms"><span class="n">02</span><span><b>The cloud looks once</b><span class="d">and writes the steps. It looks again only when it has to.</span></span><span class="who" data-who="cloud" style="--tint:var(--cloud)"><i class="dot"></i>Cloud</span></li>
      <li class="fadein" style="animation-delay:180ms"><span class="n">03</span><span><b>Your device talks you through it</b><span class="d">so your hands stay on the job.</span></span><span class="who" data-who="device" style="--tint:var(--device)"><i class="dot"></i>Device</span></li>
    </ol>
  </div>
  <div class="start-actions">
    <button class="primary" type="button" data-el="go"><span>Start</span>${icon('next', 20)}</button>
    <p class="start-note">Photos stay in memory and are never saved. They go to the cloud only when Glance looks.</p>
  </div>
</section>`);

  const go = $<HTMLButtonElement>(view, '[data-el=go]');
  go.addEventListener('click', () => {
    go.disabled = true;
    ctx.initNano();
    onStart();
  });

  ctx.root.append(view);
  return { el: view, destroy: () => leave(view) };
}
