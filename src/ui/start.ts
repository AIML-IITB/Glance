// First screen on launch: what Glance does, and one Start button. Set like the title page of a manual.
// The tap on Start also unlocks audio (the voice can't play before a tap) and starts the Gemini Nano download,
// which Chrome only allows from a user gesture. "Start over" later goes straight to the camera, not here.
import type { SavedSession } from '../store';
import type { Ctx } from './ctx';
import { $, el, esc, leave } from './dom';
import { icon, mark } from './icons';

export interface StartView { el: HTMLElement; destroy(): void }

/** "saved 2 h ago" */
export function savedAgo(at: number, now = Date.now()): string {
  const min = Math.max(0, Math.round((now - at) / 60_000));
  if (min < 1) return 'saved just now';
  if (min < 60) return `saved ${min} min ago`;
  const h = Math.round(min / 60);
  return h < 48 ? `saved ${h} h ago` : `saved ${Math.round(h / 24)} days ago`;
}

/**
 * onResume: continue a saved session (ported from Apratim's branch). The start screen offers the newest one, if any:
 * "Continue: <goal>, step 3 of 8, saved 2 h ago" with Resume and Start fresh.
 */
export function showStart(ctx: Ctx, onStart: () => void, onResume?: (saved: SavedSession) => void): StartView {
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
    <div class="resume hidden" data-el="resume" role="group" aria-label="Continue where you left off"></div>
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

  // Offer the newest saved session (text only; photos are never saved). The device copy answers at once; the
  // Firestore copy only when anonymous sign-in and the rules allow it.
  const resume = $(view, '[data-el=resume]');
  if (onResume) {
    ctx.findResumable().then((saved) => {
      if (!saved || go.disabled) return;
      const total = saved.scene.steps.length;
      resume.innerHTML = `<div class="resume-t"><span class="label">Continue</span><b>${esc(saved.goal || saved.scene.goal)}</b>
        <span class="d">Step ${saved.currentStep} of ${total} · ${esc(saved.scene.device)} · ${savedAgo(saved.updatedAt)}</span></div>
        <div class="row"><button class="secondary" type="button" data-act="drop">Start fresh</button>
        <button class="secondary resume-go" type="button" data-act="resume">${icon('jump', 18)}Resume</button></div>`;
      resume.classList.remove('hidden');
      resume.addEventListener('click', (e) => {
        const act = (e.target as HTMLElement).closest<HTMLElement>('[data-act]')?.dataset.act;
        if (act === 'drop') { resume.classList.add('hidden'); void ctx.dropSaved(saved.id); }
        if (act === 'resume') { go.disabled = true; ctx.initNano(); onResume(saved); }
      });
    }).catch((e) => console.warn('Glance: could not look for a saved session', e));
  }

  ctx.root.append(view);
  return { el: view, destroy: () => leave(view) };
}
