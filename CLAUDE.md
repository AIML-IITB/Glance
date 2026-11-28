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
- `src/ui/app.ts`: flow is camera (first) → loading → talk → finish.
- `src/ui/camera-view.ts`: full-screen camera; tap for a photo, hold to record.
  - Mode `again` (opened from talk) has a ✕ and a camera button that return to talk.
- `src/ui/loading.ts`: dial reaches 80 without a goal. Once a goal is sent it runs to 100 and moves on; the first look carries on in the background.
- `src/ui/talk.ts`: the main screen.
  - Step pill, hero, transcript with karaoke.
  - Dock: back, cloud, mic, camera, done.
  - A spoken question shows a Retry/Confirm pop-up (`.q-pop`) before it is sent.
  - It shows "Reading the photo" thinking until the intro starts speaking.
  - Taking a photo switches on cloud mode.
- `public/app.css`: industrial palette.
  - Colours: user/actions `#FF7A1A`, on-device `#4FD1E8`, cloud `#FFD21F`, done `#34D17A`, recording `#FF3B30`, background `#0C0D0E`.
  - Fonts: Barlow and Barlow Condensed. Glass panels.
  - `.screen` has `isolation: isolate`, so the newest screen always covers older ones. Without it the talk dock showed through the camera.
- Design reference: the Claude Design canvas, page "Mobile v2".

## Gotchas
- The dev server copies `public/` to `dist/` and now watches it. A server started before that fix serves stale CSS; restart `npm run dev`.
- The camera and mic are blocked in Claude's built-in browser. Check layout with DOM/`elementFromPoint` tests and mock screens; adi tests real camera and voice.
- The agent's Linux shell can't download npm packages; adi runs `npm install` on the Mac. It also can't delete files, so `_to_delete/` holds a removed homepage draft that adi can delete.
- Firebase Anonymous Auth isn't enabled yet (`auth/configuration-not-found`). Enable it in the console.

## Open items
- Homepage redesign: deferred. adi will brief it. Earlier attempts were rejected, so ask before designing.
- Spoken goal on the loading screen still auto-sends. adi hasn't said whether it needs Retry/Confirm too.
- Verify on a real phone: the first-step intro timing, and the loading → step 1 transition.
