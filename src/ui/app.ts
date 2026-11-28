// Screen flow: capture -> first look (loading) -> talking -> finish.
import type { GlanceSession } from '../guide/session';
import type { SavedSession } from '../store';
import type { Frame } from '../types';
import { openCamera, type CameraView } from './camera-view';
import type { Ctx } from './ctx';
import { showFinish, type FinishView } from './finish';
import { showLoading, type LoadingView } from './loading';
import { showStart } from './start';
import { emitSessionUpdate, showTalk, type TalkView } from './talk';

const current: { talk: TalkView | null } = { talk: null };

/** Used by the session's camera when the cloud asks for a photo. */
export function requestPhoto(): Promise<Frame> {
  if (!current.talk) return Promise.reject(new Error('No screen can take a photo right now.'));
  return current.talk.requestPhoto();
}

/** Called from the session's onUpdate. */
export function sessionUpdated() {
  emitSessionUpdate();
}

export function startApp(ctx: Ctx) {
  let session: GlanceSession;
  let cam: CameraView | null = null;
  let loading: LoadingView | null = null;
  let talk: TalkView | null = null;
  let finish: FinishView | null = null;

  function clear() {
    cam?.close(); cam = null;
    loading?.destroy(); loading = null;
    talk?.destroy(); talk = null; current.talk = null;
    finish?.destroy(); finish = null;
    ctx.speaker.cancel();
    ctx.listener.stop();
  }

  function capture() {
    clear();
    ctx.root.replaceChildren();
    ctx.frames.clear();
    session = ctx.newSession();
    let saidGoal = '';
    let saidFinal = false;
    cam = openCamera(ctx, 'first', (text, final) => {
      saidGoal = text;
      saidFinal = final;
      loading?.setGoal(text, final);
    });
    cam.result.then((frame) => {
      cam = null;
      ctx.frames.give(frame);
      loading = showLoading(ctx, session, frame, toTalk);
      if (saidGoal) loading.setGoal(saidGoal, saidFinal);
    }).catch(() => undefined);
  }

  function toTalk(opts?: { resuming?: boolean }) {
    loading?.destroy();
    loading = null;
    talk = showTalk(ctx, session, toFinish, capture, opts);
    current.talk = talk;
  }

  function toFinish() {
    talk?.setHidden(true);
    finish = showFinish(ctx, session,
      (text) => { closeFinish(); if (text) void talk?.ask(text); },
      () => { closeFinish(); void talk?.openCamera(); },
      capture);
  }

  function closeFinish() {
    finish?.destroy();
    finish = null;
    talk?.setHidden(false);
  }

  /** Continues a saved session: straight to the talk screen, no photo (the next look asks for one). */
  function resume(saved: SavedSession) {
    clear();
    ctx.root.replaceChildren();
    ctx.frames.clear();
    ctx.photoMarks = null;
    session = ctx.newSession();
    session.restore(saved).catch((e) => console.warn('Glance: resume failed', e));
    toTalk({ resuming: true });
  }

  // First launch shows the start screen; "start over" later goes straight to the camera (capture).
  const start = showStart(ctx, () => { start.destroy(); capture(); }, (saved) => { start.destroy(); resume(saved); });
}
