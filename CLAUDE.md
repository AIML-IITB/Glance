# Glance: notes for the next agent

Glance is a hands-free repair guide for the Firebase #BuildHybridAI hackathon (deadline Tue 1 Dec 2026, 03:30 IST).
- Cloud Gemini Flash looks at a photo once and returns a Scene Map (device, parts, hazards, steps).
- Gemini Nano, on the device, talks the user through the steps by voice.
- The cloud only looks again when it has to (it asks for a photo, or the user sends one).

## Working with adi (the user)
- Answers short; each step on its own line.
- Detective first: theory → evidence (logs, DOM checks, a test) → only then fix. No speculative fixes.
- Surgical, minimal changes. Do exactly what was asked; no unrequested redesigns. Over-reaching broke trust before.
- If an instruction is ambiguous, ask one short question with options.
- Don't commit or push unless asked. Nothing since the scaffold commit (5819be6) is committed yet.

## Hard rules
- `src/config.ts` is git-ignored. Never commit, print or share it.
- Never commit the App Check debug token or put it in docs/Devpost.
- Frames are never stored: not in Firestore, IndexedDB or logs. They stay in memory only.

## Stack
- Vanilla TypeScript, esbuild (`build.mjs`), firebase 13 (AI Logic), Remote Config, App Check (debug token in dev).
- Inference modes: `ONLY_IN_CLOUD` for the scene and cloud-guide models; `PREFER_ON_DEVICE` for the guide.
- Voice in: Web Speech API (`createListener`).
- Voice out: Kokoro-82M on the device via `kokoro-js` (`src/voice/kokoro.ts`, voice `af_heart`, WebGPU or wasm). It speaks sentence by sentence, preparing the next while one plays. Karaoke word timing is estimated by character position (`src/voice/timing.ts`). The model (~80 MB) loads at startup and is cached. In dev, `glanceSay('text')` in the browser console speaks a line. The old Web Speech speaker (`createSpeaker`) is unused. Kokoro does not work in Safari (its phonemizer never finishes starting up); adi decided Safari is not supported. Use Chrome.
- Retrieval: Transformers.js bge-small embeddings, falling back to BM25.
- firebase 13 `Part` types need `type`; the SDK adds it at runtime, so models are cast via `asModel`.
- Commands: `npm run dev` (serve and watch, port 5173), `npm test` (vitest, 62 pass), `npm run typecheck`.

## Code map
- `src/guide/session.ts`: the loop.
  - `start(goal, {speak})` does the first look and speaks the intro.
  - Also: `ask`, `lookNow`, `goTo(n)` (serial), `setCloudMode`.
- `src/scene/*`: first look and look-again, with schema and prompts. Steps have `kind` (action/location/inspection); updates can have a `focus` box (0..1000).
- `src/main.ts`: wiring. The tracked wrappers set `bus.setPhase('look'|'search'|'guide'|'idle')` and `bus.aiWho`; the UI uses these for the thinking shimmer and tint.
- `src/ui/app.ts`: flow is start (first launch only) → camera → loading → talk → finish. "Start over" skips the start screen.
- `src/ui/camera-view.ts`: full-screen camera; photos only (tap or Space), no video.
  - Mode `again` (opened from talk) has a ✕ and a camera button that return to talk.
- `src/ui/loading.ts`: the photo (top ~3/4) with parts boxed, a five-stage horizontal progress bar, and the goal prompt. Progress reaches 80 without a goal; once a goal is sent it runs to 100 and moves on; the first look carries on in the background.
  - Boxes: `findParts` (`src/scene/look.ts`, `PARTS_SCHEMA`, `findPartsPrompt`) is one goal-free cloud call made as soon as the photo is taken. It returns up to 12 `{label, box}` (box_2d, 0..1000). Adapted from Apratim's `locate` call on `origin/apratim`, which needs part names first.
- Steps have kinds inspection / action / testing (`location` is only used for guide replies). The first-look prompt asks for 8–16 one-thing steps with a real mix and gives a worked example; step 1 (safety) is forced to `action` in code. The cloud also writes `summary`, the spoken opening (`introLine` in `session.ts`).
- Any user action on the talk screen (step change, ask, replay, mic on) calls `speaker.cancel()` first, so speech never queues up behind clicks. The cloud toggle is silent. A speed button (1×/1.25×/1.5×) sets Kokoro's `speed`.
- Teacher / TA: the cloud's first look also writes 12–20 `notes` (likely questions with answers, `SceneMap.notes`); each look again can add up to 8 (`mergeNotes` keeps the newest 40). Notes are chunked (`kind: 'note'`) for search, and Nano gets a whole-job sheet (`buildSheet` in `src/guide/prompt.ts`: steps, parts, fasteners, hazards, notes) plus the top 4 hits. Nano's prompt says to answer from these and ask for a look only for something shown "right now" or not covered. Ported from Apratim's branch.
  - If Nano is unavailable (`LanguageModel.availability()` is not 'available'), Firebase's PREFER_ON_DEVICE quietly uses the cloud model as the guide, and replies are labelled "Cloud".
- Highlighted photos: a look again returns `highlights` (1–4 `{label, box}`, `SceneUpdate.highlights` / `Turn.highlights`). The talk screen shows that photo whole with every box (`shotHtml` / `marksHtml` in `src/ui/marks.ts`, shared with the loading screen).
- Talk screen: a speed button (0.67×–2×) and a Skip button (shown while Glance speaks) that stops the current line.
- Location questions ("where is…", "which port…", or a Nano reply of kind `location`) trigger a look with reason `location`: Nano's spoken directions are skipped and the cloud answers in one line with highlights on the (reused) photo. If that look fails, Nano's directions are spoken instead. On the talk screen, highlight labels sit under their box.
- Highlights and several similar items (branch `apratim-ui`, see `docs/branches/apratim-ui.md`):
  - The session holds the boxes of the last photo. `findParts` boxes are replaced by `locate` boxes named after the plan.
  - `session.shown()` decides what the photo panel marks: a cloud look's highlights, else the part picked on the device (`pickMarks` in `src/guide/focus.ts`), else the current step's parts.
  - The talk screen always shows the photo above the step card.
  - With several similar items (`SceneMap.choices`), the user's "the CO2 one" switches the plan on the device (`matchChoice`).
- Photo reuse: the session keeps the last photo in memory (`lastPhoto`). A look (except a camera press, reason `manual`) sends that photo again first, with `reused: { ageSec, takenAtStep }`; the cloud answers from it or returns `needNewPhoto` + `newPhotoOf`, and only then does Glance ask ("Can you take a photo of …?"). An earlier photo never moves the current step. Nano's need_look `say` is just "Let me check." Questions about how things are now (`needsFreshPhoto` in `shouldLook.ts`: "now", "yet", "did I", "I plugged it in", "is it done/connected/seated") skip the old photo and ask for a new one; the reuse prompt also says never to describe the earlier picture as current (`eval/photo-reuse.test.ts`: 13/16 → 16/16).
- Photo requests are offers (`Turn.photoHint`, Nano's `photo_hint`): Glance says "If you send a photo of X, I can check" and never waits. The talk screen shows a card with Take photo and Not now. "Done" makes no cloud call.
- Weak retrieval alone no longer triggers a look (`shouldLook`): Nano has the whole-job sheet, and off-topic questions wasted a cloud call. `lowScoreThreshold` (0.30, Remote Config `low_score_threshold`) is kept in settings but unused.
- `maxLooks` (6) caps **new photos** only (first look included). Re-sending the last photo (highlights, "is this right?") is still a cloud call and counts in `state.looks`, but doesn't use up the cap.
- Mics (loading, camera, talk) are `.mic-toggle`: off by default, tap to toggle; on = red, 1.22× and pulsing. The talk screen does not listen until the mic is tapped.
- `src/ui/talk.ts`: the main screen.
  - Status line above the dock (`paintStatus`): one place that says who is doing what: "Looking at the photo" / "Thinking", "Glance is speaking" with a Stop button, "Listening, go ahead" (red dot), "Hearing you", "Send what you said?", "Tap the mic to talk". The mic pulses red only while really listening; mic on while Glance talks shows a red outline ("armed"). A blocked microphone turns the mic off and says so.
  - Step pill, hero, transcript with karaoke.
  - Dock: back, cloud, mic, camera, done.
  - A spoken question shows a Retry/Confirm pop-up (`.q-pop`) before it is sent.
  - It shows "Reading the photo" thinking until the intro starts speaking.
  - Taking a photo switches on cloud mode.
- `public/app.css`: the "Workshop manual" design system (exploration and rationale: `docs/design/directions.html`).
  - All colours, type, spacing, radii, motion and the one shadow are tokens at the top of the file; components use the role tokens (`--bg`, `--text`, `--muted`, `--line`, `--you`, `--device`, `--cloud`, `--rec`, `--done`). Don't hard-code colours in components or in TS markup.
  - Palette: paper `#F3F1EC`, ink `#161513`, signal vermilion `#D9411A` (you, your voice, the main action, recording), blue pencil `#2D52C4` (the cloud: its answers, its marks on photos), ok green `#2C7349`. On-device answers are ink.
  - Type: Instrument Sans (UI and display) and IBM Plex Mono (labels, step numbers, provenance tags, part callouts). Labels use `.label`.
  - Provenance tag `.who`: ink square = on device, open blue square = cloud, signal square = you.
  - Photo callouts (`.mark`): corner brackets only (the part stays visible) with a numbered blue label; the same corners as the Glance mark and the camera viewfinder.
  - Layout: full screen on phones; from 960px wide the talk screen is two columns (step or photo left, conversation right) and loading/start/finish switch to wider compositions.
  - No glass, glow, grid backgrounds or pills; hierarchy from type, hairline rules and spacing.
- Icons (`src/ui/icons.ts`): one family on a 24-unit grid, square caps, mitred joins, one weight scaled by size (the stroke-width argument is ignored). `mark()` draws the Glance mark (viewfinder corners + a signal square on a third). `public/icon.svg` and the Android launcher vector use the same mark.

## Android app (Capacitor, `android/`)
- `npm run android:debug` builds the web app (dev build, so the debug token is in it), syncs it into `android/` and builds `app-debug.apk`. The copied web files (`android/app/src/main/assets/public`) are git-ignored; never commit them. Never share the debug APK publicly.
- Needs JDK 21 (`brew install openjdk@21`) and the Android SDK with platform 36; set `JAVA_HOME` and `ANDROID_HOME`.
- Inside the app (`Capacitor.isNativePlatform()` in `src/main.ts`): speech in is Android's recogniser (`src/voice/native-listener.ts`), speech out is Android's TTS (`src/voice/native-speaker.ts`, Kokoro was ~10 s per short sentence on the phone CPU). Guide answers fall back to the cloud (no Nano in WebViews).
- WebViews expose `navigator.gpu` without an adapter: `src/gpu.ts` (`webGpuUsable`) checks for a real adapter before Kokoro or the embedder pick WebGPU.
- Debugging: debug builds allow Chrome DevTools on the WebView (`chrome://inspect`, or `adb forward tcp:9333 localabstract:webview_devtools_remote_<pid>`).
- Launcher icon: `res/drawable/glance_launcher_foreground.xml` (vector Glance mark, ink + signal) on paper `#F3F1EC`. System bars: `SystemBars.style = LIGHT` (dark icons on paper).

## Gotchas
- The dev server copies `public/` to `dist/` and now watches it. A server started before that fix serves stale CSS; restart `npm run dev`.
- The camera and mic are blocked in Claude's built-in browser. Check layout with DOM/`elementFromPoint` tests and mock screens; adi tests real camera and voice.
- The agent's Linux shell can't download npm packages; adi runs `npm install` on the Mac. It also can't delete files, so `_to_delete/` holds a removed homepage draft that adi can delete.
- Firebase Anonymous Auth isn't enabled yet (`auth/configuration-not-found`). Enable it in the console.

## Open items
- Homepage redesign: deferred. adi will brief it. Earlier attempts were rejected, so ask before designing.
- Spoken goal on the loading screen still auto-sends. adi hasn't said whether it needs Retry/Confirm too.
- Verify on a real phone: the first-step intro timing, and the loading → step 1 transition.
