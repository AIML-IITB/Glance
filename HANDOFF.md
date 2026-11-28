# Glance: handoff

Read `PLAN.md` first. Each branch lists what it changes in `docs/branches/<branch>.md`; see `docs/branches/apratim.md` for this branch. The full spec is in `docs/spec.md`, and the plan PDF and deck are in `docs/`.

## Setup (about 15 minutes)

1. **Firebase access.** Ask the project owner to add you to the Firebase project `airlock-5d71a`: Project settings, then Users and permissions, as an Editor.
2. **Your own App Check debug token.** In the Firebase console, open App Check, then Apps, then the web app, then ⋮, then **Manage debug tokens**, and add a token. Any UUID works; on Windows you can make one with `[guid]::NewGuid()`. Don't reuse someone else's.
3. **Config.** Put the `src/config.ts` you were sent into `src/`. To make it yourself instead, run `cp src/config.example.ts src/config.ts`, copy `firebaseConfig` from the console (Project settings, Your apps, Web app) and paste your own debug token. Leave `recaptchaSiteKey` empty for now. `src/config.ts` is git-ignored; never commit it.
4. Run `npm install`, then `npm run dev`, and open http://localhost:5173 in Chrome. The page should say "Firebase ready" and show the Gemini Nano status.
5. **Nano.** Use Chrome 138 or later on a laptop that meets the [hardware requirements](https://developer.chrome.com/docs/ai/get-started). Check `chrome://on-device-internals`. If Nano isn't available, the guide falls back to the cloud, labelled as such. The entry still needs Nano working on the demo laptop.

## Status (Fri 27 Nov)

| Part | Files | State |
|---|---|---|
| Contracts, Firebase, build | `src/types.ts`, `src/contracts.ts`, `src/firebase.ts`, `build.mjs` | Done |
| Voice, guide, should-look rules, session loop | `src/voice/*`, `src/guide/*` | Done. Looks now need the user's go-ahead (see below) |
| Camera, first look, look again, merge | `src/camera.ts`, `src/scene/*` | Done. Reviewed, 6 bugs fixed, 30 unit tests |
| Chunking, embeddings, retrieval | `src/rag/*` | Done. 21 unit tests. Eval run, threshold set to 0.25 |
| UI | `src/main.ts`, `src/ui/render.ts`, `public/*` | Done. First real test on a phone (charging port) |
| Hosting, reCAPTCHA | `firebase.json` | Not deployed |

`npx tsc --noEmit` is clean. `npx vitest run`: 78 passed, 3 skipped (the `RUN_*` evals).

## Changes on Fri 27 Nov

### 1. Bug fixes in scene and retrieval (from review)
- `src/scene/look.ts`: if the model sent `replaceStepsFrom` with no steps, the rest of the plan was deleted. Now ignored (also in `merge.ts`).
- `src/scene/look.ts`: when the model used its own ids ("battery", "screw-1"), they were renamed but steps and `fastener.partId` kept the old ids, so the links were lost. References now follow the renames.
- `src/scene/look.ts`: retries also catch Firebase AI errors whose status is in `customErrorData.status`, and 500s.
- `src/scene/look.ts`: `firstLook` / `lookAgain` are plain functions now, so the `opts` argument (backoff, sleep) can be passed.
- `src/scene/merge.ts`: the merged scene shared arrays with the input. It now copies them and drops references to ids that don't exist.
- `src/camera.ts`: `start` no longer depends on `this`.
- `src/rag/retriever.ts`: guards against NaN scores when the calibration window is empty.

### 2. Glance never takes a photo by itself
**Problem found in testing:** after a question that wasn't in the notes (for example "did you call the cloud?"), the rule code captured a frame straight away, while the user wasn't holding anything up. Nano had just said "I didn't call the cloud", and then the code did.

**Fix (`src/guide/session.ts`):** `shouldLook` now only *proposes* a look. The session keeps it as `pendingLook` and waits.
- The user presses **Take photo** (in the camera overlay or the step bar), or says **"ready"**, "go", "take it" or "yes". Then a 3-2-1 countdown ("Hold it steady") runs, and only after that is the frame captured.
- "No", "skip", "cancel" or a new question drops the offer.
- Before asking, Glance tells the user how to hold the item: which side faces the camera, steady, filling most of the picture, good light. When Nano asks, it phrases this for the specific item. Otherwise the code adds a generic tip (`POSITION_TIP` in `session.ts`).
- A weak search match (`low_score`) only shows a quiet "not in my notes, want a photo?" card. It is not spoken.
- New session API: `pendingLook`, `takeLook()`, `skipLook()`. `lookNow()` is kept as an alias of `takeLook()`.

### 3. The cloud's answer is its own message
A look is now a separate turn (`heard: '(look)'`, `source: 'in_cloud'`) with a **cloud** badge and the reason it was taken. Nano's reply keeps its **on device** badge. Before this, the cloud's answer was appended to Nano's message under the "on device" badge. The "cloud turns" counter now counts only guide replies that fell back to the cloud; looks are counted under "cloud looks".

Badge labels: `photo: Glance asked`, `photo: you asked`, `photo: step check`, `photo: not in my notes`, `photo: you took it`. These replace "looked: unsure", which read as if the *user* was unsure.

### 4. Nano knows what Glance is (`src/guide/prompt.ts`)
The guide prompt now has a short **HOW GLANCE WORKS** section:
- Nano runs on this computer and never sees the camera.
- The cloud looked once at the start and wrote the notes.
- New photos are taken only when the user presses Take photo or says ready.
- Photos are never stored.

Questions about Glance, the cloud or privacy get a true answer from that section. Off-topic questions (weather, music) get "I can only help with this job" plus a reminder of the current step, with no photo.

`shouldLook` also skips the low-score look for questions about Glance or small talk (the `META` regex in `src/guide/shouldLook.ts`). The parser's fallback reply now coaches the user instead of "Let me take a look."

### 5. Low-score threshold 0.35 → 0.25 (`src/firebase.ts`)
From `RUN_EMBED=1 npx vitest run eval/rag-eval.test.ts --silent=false` (bge-small, hybrid; 1 scene, 32 questions):

| Threshold | Answerable questions that would trigger a look | Unrelated questions caught |
|---|---|---|
| 0.35 | 4 of 20 | 6 of 6 |
| 0.25 | 1 of 20 | 6 of 6 |

No threshold separates "needs a fresh look" from "already known" questions. Nano's `need_look` has to catch those. Remote Config `low_score_threshold` overrides this default if set.

### 6. Known issues found in testing
- **Anonymous Auth is not enabled:** `auth/configuration-not-found`. Enable it under Authentication, then Sign-in method, then Anonymous. Nothing depends on it yet.
- **Speech recognition goes to Google's servers** on this Chrome setup; the chip says "Speech: Chrome cloud". Typed questions work offline, but speech may not. Check this before filming the "Wi-Fi off" shot.
- **The first Nano prompt took about 3.1 s.** The target is under 2 s median, so measure it during the real flow.
- **The scene prompt assumes electronics.** Step 1 is always "shut down, unplug, disconnect the battery", which reads oddly for a bag or a zipper. Possible next step: make that rule depend on whether the item has power (domain packs).
- **The App Check debug token in `config.ts` was made for Airlock.** Add your own (Setup, step 2).
- **The dev server copies `public/` only at start.** Restart `npm run dev` after editing `public/*`.

### Proposed contract changes (not applied)
- Add an optional `opts?: { backoffMs?: number[]; sleep?: (ms: number) => Promise<void> }` parameter to `FirstLookFn` and `LookAgainFn`.
- `SessionDeps` has one `sceneModel`, but a first look and a look again need different response schemas. `main.ts` binds each look function to its own model as a workaround. Consider `sceneModel` plus `updateModel`.
- Say whether `SceneUpdate.unsure` replaces or extends the scene's list (today `mergeUpdate` merges them).
- Firebase's `GenerativeModel` is not assignable to `ModelLike` in firebase 13.4, because its `Part` type wants a `type` field. The SDK adds that field at runtime (`assignPartType`), so `main.ts` casts.

## Next steps

1. Run full tests in Chrome: phone (SIM tray, charging port), iron (cleaning the soleplate; also check that it refuses "open it up" because of mains voltage), and a laptop for the main demo.
2. Measure Nano reply time and the look time.
3. **Hosting.**
   - Create a reCAPTCHA v3 key for `airlock-5d71a.web.app` and register it in App Check.
   - Put the key in `recaptchaSiteKey`.
   - Run `npm run deploy`. The build refuses to finish if the debug token ends up in the bundle.
4. Record the video (3 minutes or less), then do the README and the Devpost submission. The deadline is **Tue 1 Dec 2026, 03:30 IST**.

## Rules

- Never commit or share `src/config.ts`, or a `dist/` built with `npm run dev`; both contain the debug token.
- Frames are never stored.
- Real-model evals cost free-tier quota, and the quota is shared across the project.
- `eval/photos/` holds Wikimedia images with their licences listed in `SOURCES.md`. It is git-ignored.
