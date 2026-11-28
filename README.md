# Glance

A hands-free guide for repairs and other hands-on jobs. Take one photo, say what you want to do, and Glance talks you through it step by step, so your hands stay on the job.

Built for the Firebase **#BuildHybridAI** hackathon with Firebase AI Logic's hybrid inference: a cloud model does the looking, Gemini Nano on the device does the talking.

## How it works

**The cloud is the teacher; the device is the TA.**

1. **Photo and goal.** You take a photo (or pick one) and say or type the goal, for example "replace the SSD".
2. **Parts are boxed straight away.** While you type, one quick cloud call names and boxes the parts it can see.
3. **The cloud teaches.** Gemini (cloud) looks at the photo once and writes a *Scene Map*:
   - the parts, fasteners and hazards;
   - 8–16 short steps, each tagged **inspection**, **action** or **testing**;
   - a spoken opening summary;
   - 12–20 **notes**: questions a beginner is likely to ask, answered ahead of time.
4. **The device answers.** The Scene Map is cut into small facts and indexed on the device (bge-small embeddings, BM25 fallback). For each question, Gemini Nano gets a sheet of the whole job plus the closest notes, and answers on the device.
5. **The cloud looks again only when it has to.**
   - "Where is…?" questions come back as the photo with the part highlighted.
   - Questions about something you're showing ("is this right?") send the **last photo again** first.
   - Glance asks for a new photo, naming exactly what to photograph, only if the old one can't answer.
6. **Voice both ways.**
   - Speech in: Web Speech API, tap-to-toggle mic, with a Retry/Confirm pop-up before anything is sent.
   - Speech out: Kokoro-82M running on the device (`kokoro-js`), with word-by-word subtitles, a speed button (0.67×–2×) and a Skip button.

If Gemini Nano isn't available in the browser, Firebase's `PREFER_ON_DEVICE` mode uses the cloud model instead, and answers are labelled **Cloud**.

## Privacy

- Photos stay in memory only. They are never written to Firestore, IndexedDB, storage or logs, and each is replaced by the next one.
- Guide questions are answered on the device when Gemini Nano is available.
- The voice (Kokoro) runs on the device; spoken text never leaves it.
- Photos go to the cloud model only for the first look, the part boxes, and the looks described above.

## Requirements

- **Desktop Chrome** (148 or later). Safari is not supported: Kokoro's text-to-sounds step doesn't start there.
- **For on-device answers (Gemini Nano):** see Chrome's [built-in AI requirements](https://developer.chrome.com/docs/ai/get-started).
  - At least 22 GB free disk space.
  - More than 4 GB of GPU memory, or 16 GB RAM with 4+ CPU cores.
  - Check `chrome://on-device-internals`; in the console, `await LanguageModel.availability()` should return `available`.
- **First run downloads** about 80 MB for the voice and about 130 MB for the search embeddings. Both are cached afterwards.

## Setup

1. Copy `src/config.example.ts` to `src/config.ts` and fill in your Firebase web config and your own App Check debug token. `src/config.ts` is git-ignored: **never commit it**, and never put the debug token in docs or a Devpost entry.
2. In the Firebase console, enable **Anonymous** sign-in (Authentication → Sign-in method).
3. Install and run:

```
npm install
npm run dev        # http://localhost:5173 (rebuilds on change; restart after editing build.mjs)
```

| Command | What it does |
|---|---|
| `npm test` | Unit tests (vitest) |
| `npm run typecheck` | TypeScript check |
| `npm run build` | Production build (fails if the debug token would end up in the bundle) |
| `npm run deploy` | Build and deploy to Firebase Hosting |

In dev builds, `glanceSay('text')` in the browser console speaks a line with the Kokoro voice.

## Code map

| Path | What it does |
|---|---|
| `src/main.ts` | Wiring: models, voice, retrieval; phase tracking for the "thinking" UI |
| `src/firebase.ts` | Firebase, App Check, Remote Config settings (models, `low_score_threshold`, `max_looks`) |
| `src/scene/` | Cloud calls: first look, look again, find parts. Their schemas, prompts and parsing; merging updates |
| `src/guide/session.ts` | The loop: start, ask, look (photo reuse), step moves, cloud mode |
| `src/guide/guide.ts`, `prompt.ts`, `shouldLook.ts` | The on-device guide (Nano), its job sheet, and when to look |
| `src/rag/` | Chunking the Scene Map, embeddings, BM25, retrieval |
| `src/voice/` | Speech in (`listener.ts`), Kokoro voice (`kokoro.ts`), word timing (`timing.ts`) |
| `src/ui/` | Screens: `camera-view`, `loading`, `talk`, `finish`; `marks.ts` draws boxes on photos |
| `public/` | `index.html`, `app.css` (industrial palette, glass panels) |
| `tests/` | Unit tests |
| `eval/` | Model evals (skipped by default) |

More detail for contributors is in `CLAUDE.md` and `HANDOFF.md`. Manual test cases are in [`TEST_PROMPTS.md`](TEST_PROMPTS.md).

## Licence

Apache-2.0. See `LICENSE`.
