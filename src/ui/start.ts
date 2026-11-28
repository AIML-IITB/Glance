// First screen on launch: what Glance does, in three lines, and one Start button.
// The tap on Start also unlocks audio (the voice can't play before a tap) and starts the Gemini Nano download,
// which Chrome only allows from a user gesture. "Start over" later goes straight to the camera, not here.
import type { Ctx } from './ctx';
import { $, el, leave } from './dom';
import { icon } from './icons';

export interface StartView { el: HTMLElement; destroy(): void }

export function showStart(ctx: Ctx, onStart: () => void): StartView {
  const view = el(`
<section class="screen enter start" aria-label="Welcome to Glance">
  <div class="bg glow" style="--tint-rgb:255, 122, 26"></div>
  <div class="start-mid">
    <div class="start-brand fadein">
      <span class="start-logo" aria-hidden="true">${icon('camera', 34, 2.2)}</span>
      <h1 class="cond">Glance</h1>
      <p>Hands-free help for hands-on jobs.</p>
    </div>
    <ol class="start-steps">
      <li class="glass fadein" style="animation-delay:80ms">
        <span class="start-ic" style="color:var(--user)">${icon('camera', 22)}</span>
        <span><b>Take one photo</b> of the job and say what you want to do.</span>
      </li>
      <li class="glass fadein" style="animation-delay:160ms">
        <span class="start-ic" style="color:var(--cloud)">${icon('cloud', 22)}</span>
        <span><b>The cloud looks once</b> and writes the steps, and looks again only when it has to.</span>
      </li>
      <li class="glass fadein" style="animation-delay:240ms">
        <span class="start-ic" style="color:var(--device)">${icon('chip', 22)}</span>
        <span><b>Your device talks you through it</b>, so your hands stay on the job.</span>
      </li>
    </ol>
  </div>
  <div class="start-actions">
    <button class="primary" type="button" data-el="go">${icon('camera', 20, 2.4)}Start</button>
    <p class="start-note">Photos are kept in memory only and never saved. They go to the cloud only when Glance looks.</p>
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
