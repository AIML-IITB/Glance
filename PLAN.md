# Glance — prototype build plan

**A hands-free guide for repairs that only looks when it has to.** A web app (Chrome desktop, Firebase Hosting). The user points a camera at a job ("replace the SSD in this laptop") and talks. Cloud Gemini **looks** at a frame and writes a Scene Map; Gemini Nano on the laptop **talks** the user through it, turn by turn, and asks the cloud to look again only when it doesn't know.

Firebase #BuildHybridAI entry. Deadline **Tue 1 Dec 2026, 03:30 IST**. Full content spec: `docs/spec.md`.

## The loop

1. Camera on. User says the goal. **First look** (cloud, `ONLY_IN_CLOUD`): frame + goal → `SceneMap` (parts, fasteners, steps, hazards, unsure).
2. `chunkScene(scene)` → chunks (one per step/part/fastener/hazard + device). `Retriever.index(chunks)` embeds them on the device.
3. User speaks → `Listener` → text. `Retriever.search(text, 4)` → hits.
4. `guide(model, {question, hits, currentStep, …})` (Gemini Nano, `PREFER_ON_DEVICE`) → `GuideReply {action, say, look_for?}`. `Speaker.say(reply.say)`.
5. `shouldLook({reply, question, hits, lowScoreThreshold})` → if true: Glance **proposes** a look and tells the user how to hold the item (`pendingLook`). Nothing is captured until the user presses **Take photo** or says "ready"; then a 3-2-1 countdown, capture, **look again** (cloud) with `look_for` → `SceneUpdate` → `mergeUpdate` → re-chunk, re-index → speak `update.answer` as its own cloud-badged turn.
6. `step_done` → `currentStep + 1` (and an offer to check it with a photo).

## Hard rules

- Contracts in `src/types.ts` and `src/contracts.ts` are fixed. Need a change? Say so in your report; don't edit them.
- Cloud calls only in `src/scene/*` (looks). Guide uses `fb.guideModel` (PREFER_ON_DEVICE); record `response.inferenceSource` on every turn and show it.
- Frames are never stored (not Firestore, not IndexedDB, not logs).
- Every model output is parsed defensively (strip ``` fences, validate shape, fill defaults); a bad reply must not crash the loop.
- Nano: English only, one prompt at a time, keep each guide prompt under ~3,000 tokens (it has ~9k total and needs room to answer).
- Safety in prompts: always warn to unplug power and disconnect the battery; refuse mains-voltage, power-supply internals, swollen/damaged battery cells. Glance explains; the user does. Say when unsure.
- Spoken text: short sentences, no markdown, no lists, numbers spoken plainly.
- Tests with fakes only (no network) in `tests/`. Real-model evals in `eval/`, skipped unless `RUN_CLOUD=1`.
- Never print or commit `src/config.ts` (App Check debug token).

## Layout and ownership

| Path | Owner | What |
|---|---|---|
| `src/types.ts`, `src/contracts.ts`, `src/firebase.ts`, `build.mjs`, `firebase.json` | lead | Contracts, Firebase, build |
| `src/camera.ts`, `src/scene/{schema,prompt,look,merge}.ts`, `tests/scene.test.ts`, `eval/scene-eval.test.ts` | agent A | Camera capture, first look, look again, merge |
| `src/rag/{chunk,embedder,bm25,retriever}.ts`, `tests/rag.test.ts` | agent B | Chunks, on-device embeddings (fallback BM25), retrieval |
| `src/voice/{listener,speaker}.ts`, `src/guide/{schema,prompt,guide,shouldLook,session}.ts`, `tests/guide.test.ts` | agent C | Speech in/out, Nano guide, escalation rules, session loop |
| `src/main.ts`, `src/ui/*`, `public/index.html`, `public/app.css` | wave 2 | UI |

## Firebase AI Logic facts (firebase@13.4.0)

- `fb.sceneModel(schema)` → `ONLY_IN_CLOUD`, JSON out via `responseJsonSchema`. Image: `model.generateContent([{ inlineData: { mimeType: 'image/jpeg', data: base64 } }, { text: prompt }])`.
- `fb.guideModel(schema)` → `PREFER_ON_DEVICE`; on-device uses `promptOptions.responseConstraint`, cloud fallback uses `responseJsonSchema` (same schema). `result.response.text()`, `result.response.inferenceSource` (`'on_device' | 'in_cloud'`).
- `model.initializeDeviceModel()` must follow a user click (download can take minutes the first time).
- Free tier: `gemini-3.5-flash-lite` ≈ 3 s/call; occasional 429s → retry with backoff (3/8/20 s).
- Node evals: `eval/cloud.mjs` → `loadCloudModel(modelName, generationConfig)` exchanges the App Check debug token over REST.

## Commands

```bash
npm run dev        # http://localhost:5173 (debug App Check token)
npm run build      # production build for Hosting (token stripped; build fails if it leaks)
npm test
npm run typecheck
```
