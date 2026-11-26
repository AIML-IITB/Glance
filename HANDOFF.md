# Glance: handoff

Read `PLAN.md` first. The full spec is in `docs/spec.md`, and the plan PDF and deck are in `docs/`.

## Setup (about 15 minutes)

1. **Firebase access.** Ask the project owner to add you to the Firebase project `airlock-5d71a`: Project settings, then Users and permissions, as an Editor.
2. **Your own App Check debug token.** In the Firebase console, open App Check, then Apps, then the web app, then ⋮, then **Manage debug tokens**, and add a token. Any UUID works; on Windows you can make one with `[guid]::NewGuid()`. Don't reuse someone else's.
3. **Config.** Put the `src/config.ts` you were sent into `src/`. To make it yourself instead, run `cp src/config.example.ts src/config.ts`, copy `firebaseConfig` from the console (Project settings, Your apps, Web app) and paste your own debug token. Leave `recaptchaSiteKey` empty for now. `src/config.ts` is git-ignored; never commit it.
4. Run `npm install`, then `npm run dev`, and open http://localhost:5173 in Chrome. The page should say "Firebase ready" and show the Gemini Nano status.
5. **Nano.** Use Chrome 138 or later on a laptop that meets the [hardware requirements](https://developer.chrome.com/docs/ai/get-started). Check `chrome://on-device-internals`. If Nano isn't available, the guide falls back to the cloud, labelled as such. The entry still needs Nano working on the demo laptop.

## Status (Thu 26 Nov)

| Part | Files | State |
|---|---|---|
| Contracts, Firebase, build | `src/types.ts`, `src/contracts.ts`, `src/firebase.ts`, `build.mjs` | Done |
| Voice, guide, should-look rules, session loop | `src/voice/*`, `src/guide/*` | Done. 24 unit tests. Stand-in eval: 26/30 |
| Camera, first look, look again, merge | `src/camera.ts`, `src/scene/*` | Code written; the agent was stopped. **No unit tests yet** (`tests/scene.test.ts`). The real eval ran on 3 photos; results are in `eval/results/scene-*.json`, so review them |
| Chunking, embeddings, retrieval | `src/rag/*` | Code written; the agent was stopped. **No unit tests yet** (`tests/rag.test.ts`). `eval/rag-eval.test.ts` exists but hasn't been checked |
| UI | `src/main.ts` (placeholder), `src/ui/*` | **Not started** |
| Hosting, reCAPTCHA | `firebase.json` | Not deployed |

`npx tsc --noEmit` is clean.

## Next steps

1. Review and test `src/scene/*` and `src/rag/*`. Write the missing unit tests and run `RUN_EMBED=1 npx vitest run eval/rag-eval.test.ts`.
2. **Calibrate the low-score threshold.** `shouldLook` takes a new look whenever the top retrieval score is under `lowScoreThreshold` (0.35, set in Remote Config). Set it from the real retriever's scores, or Glance will look too often.
3. Build the UI in `src/main.ts` and `src/ui/*`:
   - camera view and a goal box
   - a push-to-talk button, plus typed input
   - a transcript with **on device** and **cloud** badges
   - a step list with the current step highlighted
   - counters for looks and on-device turns
   - Nano status, and an **Enable on-device model** button. `initializeDeviceModel` must run after a click.
   - Wire everything with `createSession(deps)` from `src/guide/session.ts`.
4. Run a full test in Chrome with a real laptop under the camera.
5. **Hosting.**
   - Create a reCAPTCHA v3 key for `airlock-5d71a.web.app` and register it in App Check.
   - Put the key in `recaptchaSiteKey`.
   - Run `npm run deploy`. The build refuses to finish if the debug token ends up in the bundle.
6. Record the video (3 minutes or less), then do the README and the Devpost submission. The deadline is **Tue 1 Dec 2026, 03:30 IST**.

## Rules

- Never commit or share `src/config.ts`, or a `dist/` built with `npm run dev`; both contain the debug token.
- Frames are never stored.
- Real-model evals cost free-tier quota, and the quota is shared across the project.
- `eval/photos/` holds Wikimedia images with their licences listed in `SOURCES.md`. It is git-ignored.
