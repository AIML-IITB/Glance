# Glance — build plan (content spec for the PDF and deck)

Working name: **Glance**. Tagline: **"A hands-free guide for repairs that only looks when it has to."**
Firebase #BuildHybridAI entry. Deadline **Tue 1 Dec 2026, 03:30 IST**. Today is Thu 26 Nov. One person plus Claude; Sonnet agents write most of the code.

## The problem
When you fix something with your hands (open a laptop, swap an SSD, replace a fan), you can't scroll a video or type a question. Voice assistants don't see what you see. Sending a live camera feed to a big cloud model is slow, expensive and streams your room to the cloud all the time.

## The idea in one line
A big cloud model **looks once** and writes a full guide to what is in front of you. A small model **on your laptop** talks you through it by voice, and asks the big model to **look again** only when it doesn't know.

## The flow
1. **Point and ask.** User points the camera at the job and says the goal: "I want to replace the SSD in this laptop."
2. **Cloud looks (Gemini Flash, `ONLY_IN_CLOUD`).** One frame + the goal → a **Scene Map** (JSON): every part it can see (name, where it is, what it does), every fastener (type, size, location, count), numbered steps to reach the goal (instruction, parts, warning, how to check it's done), hazards, and things it isn't sure about.
3. **Chunk and embed (device).** Each step, part, fastener and hazard becomes one chunk. A small embedding model in the browser (EmbeddingGemma via Transformers.js; BM25 keyword search as fallback) embeds them. Stored in IndexedDB.
4. **Talk (device).** Speech to text with the Web Speech API (on-device recognition where Chrome supports it). Text to speech with `speechSynthesis`.
5. **Retrieve (device).** Query → top 3–4 chunks + **the current step always**.
6. **Guide (Gemini Nano, `PREFER_ON_DEVICE`).** Nano gets the question + chunks and must return JSON: `{ action: "answer" | "need_look" | "step_done", say, look_for? }`. `say` is spoken.
7. **Escalate (code, deterministic).** If `action == "need_look"`, or the user says "look at this", or a step is marked done, or retrieval scores are all low: code captures a new frame and sends it to the cloud with `look_for` and a summary of the current Scene Map. The cloud returns a **Scene Update** (new/changed parts, next steps). Code merges it, re-embeds the changed chunks, and the loop continues.

## Why it has to be hybrid
| | |
|---|---|
| **Can't be cloud-only** | A voice conversation needs answers in about a second, and a repair is 30–60 turns. Sending every turn and a live feed to the cloud is slow, costly and streams the user's room. |
| **Can't be device-only** | Nano can't reliably identify parts, screws and steps from a photo of a whole laptop, and its ~9k-token window can't hold a full repair guide. |
| **The split** | The cloud looks 3–6 times per repair. The device handles every turn of talk. The camera stays on the laptop between looks. |

## Where each model runs
| Step | What | Where | Firebase API |
|---|---|---|---|
| Scene Map / Scene Update | Gemini Flash (image in, JSON out) | Cloud | AI Logic `ONLY_IN_CLOUD`, `responseJsonSchema` |
| Guide replies | Gemini Nano | Device (cloud fallback, labelled) | AI Logic `PREFER_ON_DEVICE`, `responseConstraint`, `inferenceSource` badge |
| Embeddings, retrieval | EmbeddingGemma / BM25 | Device | — |
| Speech in / out | Web Speech API, speechSynthesis | Device | — |
| Escalation trigger | plain code | Device | — |

Note: here the guide is allowed to fall back to the cloud (unlike Fine Print), because nothing private is in the question. Every reply shows an "on device" or "cloud" badge from `inferenceSource`.

## Other Firebase products
- **Hosting**: the web app is served from `*.web.app` (installable as a PWA).
- **App Check**: reCAPTCHA v3 on the hosted domain (works properly here, unlike in an extension); debug token for localhost.
- **Authentication**: anonymous.
- **Firestore**: saved sessions (Scene Map + progress), so a repair can be resumed. Frames are never stored.
- **Remote Config**: `scene_model`, `guide_mode`, `low_score_threshold`, `max_looks`.

## Data contracts (src/types.ts)
- `SceneMap { id, goal, device, parts: Part[], fasteners: Fastener[], steps: Step[], hazards: string[], unsure: string[], version, createdAt }`
- `Part { id, name, where, purpose }`
- `Fastener { id, type, size?, where, count, partId? }`
- `Step { n, instruction, partIds, fastenerIds, warning?, doneWhen }`
- `Chunk { id, kind: "step"|"part"|"fastener"|"hazard", ref, text, embedding? }`
- `GuideReply { action: "answer"|"need_look"|"step_done", say, look_for? }`
- `SceneUpdate { addParts, updateParts, addSteps, replaceStepsFrom?, notes }`
- `Turn { at, heard, reply, source: "on_device"|"in_cloud", chunkIds, looked }`
- Session state: `{ sceneMap, currentStep, turns, looks }`

## Architecture (modules)
| Path | Owner | What |
|---|---|---|
| `src/types.ts`, `src/contracts.ts`, `src/firebase.ts`, build, hosting config | lead (Claude) | Contracts, Firebase, App Check |
| `src/camera.ts`, `src/scene/*` (prompt, schema, cloud call, merge update) | agent A | Frame capture, Scene Map and Scene Update |
| `src/rag/*` (chunker, embedder, BM25 fallback, store, retrieve) | agent B | Chunks, embeddings, retrieval |
| `src/voice/*`, `src/guide/*` (Nano prompt, reply schema, escalation rules, loop) | agent C | Speech in/out, guide loop, escalation |
| `src/ui/*` | agent A or C, wave 2 | Camera view, transcript, step list, "on device / cloud" badges, look counter |
| `eval/*` | lead | Real-model tests |

## The demo task
Main: **replace the SSD (or RAM) in a laptop**: bottom panel screws, battery connector, M.2 screw, swap, reassemble. Backup: open a desktop PC and reseat RAM. Camera: a webcam or phone on a stand above the desk.

## How we'll know it works (go/no-go)
1. **Scene Map accuracy**: on 5 real photos, ≥ 80% of parts and fasteners named correctly (hand-checked).
2. **Escalation**: 30 scripted questions per scene, half answerable from the chunks, half not. Nano picks the right action (answer vs need_look) in ≥ 80%.
3. **Speed**: on-device reply p50 under 2 s; a look under 6 s.
4. **Cost**: ≤ 6 cloud calls for a full SSD swap.
5. **End to end**: one full SSD swap in Chrome by voice, filmed.

## Timeline
| Day | Goal | Work |
|---|---|---|
| Thu 26 Nov | Foundations | Plan + deck. Check Nano on the laptop (`chrome://on-device-internals`). Firebase web app, Hosting, App Check (reCAPTCHA v3). Contracts. Scene Map prompt tested on 5 photos. |
| Fri 27 Nov | Wave 1 (3 agents in parallel) | A: camera + Scene Map/Update. B: chunking, embeddings, retrieval. C: voice + Nano guide + escalation. First Devpost draft 22:00. |
| Sat 28 Nov | Integration | UI (wave 2), full loop, escalation eval, real-model tests. Feature freeze 22:00. |
| Sun 29 Nov | Polish + video | Deploy to Hosting, PWA install on phone (cloud fallback, labelled), record the demo, cut to under 3 minutes. |
| Mon 30 Nov | Submit | README, architecture diagram, final Devpost by 18:00 IST. Buffer until 03:30. |

## Android
- Hackathon's hybrid requirement is Gemini Nano in Chrome on the web. Chrome on Android doesn't give web pages Nano.
- Plan: the web app installs as a PWA on a phone; there the guide runs in the cloud and says so. A native Android app (Gemini Nano through Android's on-device APIs on supported phones) is **after the hackathon**.

## Risks and fallbacks
| Risk | Fallback |
|---|---|
| Nano not available on the laptop | Find out on day 1. `PREFER_ON_DEVICE` keeps the app working via the cloud, but the entry needs on-device; fix the laptop setup first. |
| Nano picks the wrong action | Code rules back it up: low retrieval scores, "this/here/look" words, step done → look. |
| Cloud misnames a part from one photo | Scene Map lists `unsure` items; Glance asks for a closer look instead of guessing. |
| Embedding model too big/slow | BM25 keyword retrieval (no download). |
| Speech recognition noisy | Big push-to-talk button + typed input. |
| Free-tier 429s | Retry with backoff; cap looks per session (Remote Config). |

## Safety
- Glance explains; the user does. It says when it isn't sure.
- Always warns: unplug power, disconnect the battery first, anti-static.
- Refuses mains-voltage, power-supply internals and battery-cell repairs.

## Video (≤ 3 min)
| Time | Shot |
|---|---|
| 0:00 | Hands on a laptop, can't type. "Which screw is this?" |
| 0:20 | Point camera, say the goal. Scene Map appears (parts, screws, steps). |
| 0:50 | Voice Q&A, answers with "on device" badge, ~1 s each. |
| 1:30 | "Is this the right connector?" → Nano says need_look → camera flash → cloud badge → answer. |
| 2:10 | Look counter: 4 cloud looks, 37 on-device turns. Wi-Fi off: talk still works. |
| 2:40 | Architecture slide, Firebase products. |

## Deck outline (~13 slides)
1. Title: Glance + tagline
2. The problem (hands busy, video can't answer, cloud-everything is slow and watches your room)
3. The idea in one line (look once, talk locally, look again when needed)
4. The flow (7 steps, cloud/device badges)
5. Why hybrid (can't be cloud-only / can't be device-only / the split, with numbers 3–6 looks vs 30–60 turns)
6. Where each model runs (table)
7. The escalation loop (diagram: question → retrieve → Nano JSON → answer or need_look → frame → cloud → Scene Update → merge)
8. Firebase products used
9. Build split: lead + 3 Sonnet agents
10. Timeline Thu–Mon
11. Go/no-go metrics
12. Risks and fallbacks + safety
13. Demo video plan, and Android after the hackathon
