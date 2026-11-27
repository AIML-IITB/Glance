# Branch `apratim`

What this branch adds on top of `main` (commit 5819be6, the first scaffold). Read this before merging. The full write-up, with eval numbers, is in `HANDOFF.md` under "Changes on Fri 27 Nov".

## Logic changes (behaviour is different from `main`)

| Change | Before (`main`) | After (`apratim`) | Files |
|---|---|---|---|
| **Looks need the user's go-ahead** | When `shouldLook` said yes, the session captured a frame straight away, even if the user wasn't holding anything up | `shouldLook` only *proposes* a look (`session.pendingLook`). Glance tells the user how to hold the item, and the frame is captured only after **Take photo** or a spoken "ready" / "go" / "yes", followed by a 3-2-1 countdown. "No", "skip" or a new question drops it | `src/guide/session.ts`, `src/main.ts` |
| **Weak search match is quiet** | Spoken look, automatic | A quiet "not in my notes, want a photo?" card in the UI only | `src/guide/session.ts` |
| **No look for meta or small talk** | "Did you call the cloud?" triggered a low-score look | Questions about Glance, the cloud, privacy, thanks or greetings never suggest a photo (`META` regex) | `src/guide/shouldLook.ts` |
| **Cloud answer is its own turn** | The cloud's answer was appended to Nano's turn, under the "on device" badge | A separate turn: `heard: '(look)'`, `source: 'in_cloud'`, with the look reason. "Cloud turns" counts only guide replies that fell back to the cloud | `src/guide/session.ts`, `src/ui/render.ts` |
| **Nano knows what Glance is** | No self-description; Nano guessed when asked how it works | A "HOW GLANCE WORKS" section in the guide prompt, plus rules for off-topic questions ("I can only help with this job") | `src/guide/prompt.ts` |
| **need_look wording** | `say` was always "Let me take a look." | `say` tells the user what to show and how to hold it. The parser fallback coaches the user too | `src/guide/prompt.ts`, `src/guide/guide.ts` |
| **Low-score threshold** | 0.35 | 0.25, from `eval/rag-eval.test.ts` | `src/firebase.ts` |

## Features added after the first commit

### Voice commands (rules, no model)
- **What it does:** short whole-sentence commands are handled by plain code before the guide is called. They are instant and work offline.
  - **The commands:** "next", "back", "repeat", "where am I", "slower", "faster", "stop" and "help", with common variants.
  - **Fillers ignored:** "okay", "hey Glance" and "please" don't stop a command from matching.
  - **Questions still go to Nano:** "what's next after the fan?" or "repeat the battery warning" are not treated as commands.
- **Code:**
  - `src/guide/commands.ts`: `parseCommand`, `normalizeUtterance`, `HELP_TEXT`.
  - `src/guide/session.ts`: `runCommand`. Commands are recorded as `source: 'rules'` turns, labelled "instant, no model" in the UI.
  - A command drops a pending photo offer.
- **New optional dependency:** `SessionDeps.voice` (`slower()` / `faster()`). `EventSpeaker.rate` runs from 0.6 to 1.6. The `Speaker` contract is unchanged.
- **Tests:** `tests/commands.test.ts` (25).

### Hybrid savings meter
- **What it shows:** a "Hybrid savings, this session" panel under the counters.
  - Four headline numbers: % fewer cloud tokens, photos kept on this device, less waiting, and $ saved per 1,000 repairs like this one.
  - A table comparing Glance with a cloud-only assistant: replies on device, cloud calls, tokens, cost, upload size and waiting time.
- **How it is measured:**
  - `src/ui/meter.ts` wraps every model (`metered(model, 'look' | 'guide', meter)`).
  - Cloud calls record the real `usageMetadata` (prompt, output and thinking tokens), the upload size and the wall time.
  - On-device Nano replies and instant voice commands count as local replies. Their tokens are estimated at 4 characters per token.
- **The cloud-only baseline:** every local reply would have been one more cloud call with a photo. It is costed at this session's *measured* average look (tokens, upload and time), so it follows the real photo and scene size. Before the first look is measured, a fixed estimate is used and labelled as such.
- **Prices:** in `PRICES`. `gemini-3.5-flash-lite` is $0.30 input and $2.50 output per 1M tokens (Google Gemini API pricing, paid tier, checked 27 Nov 2026). Unknown models are priced as Flash-Lite and labelled. On the free tier the real cost is $0, so the panel shows paid-tier prices.
- **Dev builds only:** `glance.meter` is available in the console for inspection.
- **Tests:** `tests/meter.test.ts` (8).

## Session API changes (`src/guide/session.ts`, not the frozen contracts)
- New: `pendingLook: PendingLook | null`, `takeLook()`, `skipLook()`.
- New exports: `POSITION_TIP` and `GO_AHEAD`, the generic "how to hold it" lines.
- `lookNow()` is kept as an alias of `takeLook()`.

## Bug fixes (scene and retrieval)
- **Empty replace:** `replaceStepsFrom` with no steps no longer wipes the rest of the plan (`src/scene/look.ts`, `src/scene/merge.ts`).
- **Renamed ids:** when the model's ids are renamed, step and fastener references now follow them (`src/scene/look.ts`).
- **Retries:** Firebase AI errors carrying the status in `customErrorData.status`, and 500 errors, are now retried (`src/scene/look.ts`).
- **Look options:** `firstLook` and `lookAgain` now accept their `opts` argument (`src/scene/look.ts`).
- **Merge purity:** `mergeUpdate` no longer shares arrays with its input, and drops references to ids that don't exist (`src/scene/merge.ts`).
- **Camera:** `start` no longer depends on `this` (`src/camera.ts`).
- **Retriever:** guards against NaN scores (`src/rag/retriever.ts`).

## New
- **UI:** `public/index.html`, `public/app.css`, `src/ui/render.ts` and `src/main.ts`. Camera with a flash and countdown, photo-request card, steps, scene panel, transcript with on device / cloud / rules badges, push-to-talk (button or space bar), counters, status chips, and the Nano enable button.
- **Tests:** `tests/scene.test.ts` (30) and `tests/rag.test.ts` (21). `tests/guide.test.ts` is updated for user-confirmed looks. In total: 78 passed, 3 skipped.
- **Eval:** `eval/rag-eval.test.ts` now runs a threshold sweep.

## Merge notes
- **Contracts are unchanged.** `src/types.ts` and `src/contracts.ts` are untouched. One comment in `types.ts` is now out of date: it says "code decides to look again", but looks are now user-confirmed. Proposed contract changes are listed in `HANDOFF.md`.
- **If another branch edits `src/guide/session.ts` or `tests/guide.test.ts`, expect conflicts.** This branch rewrote the look flow in both.
- **Config is not committed.** `src/config.ts` stays git-ignored.
