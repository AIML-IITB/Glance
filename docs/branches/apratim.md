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

### Boxes on the last photo ("point at it")
- **What it does:** the latest photo sent to the cloud is shown beside the live camera, with a box around each part and fastener the cloud found in it.
  - **Highlighted part:** the one being discussed is highlighted and labelled. Right after a look, that is the cloud's `focus`. After a Nano reply, it is the part or fastener from Nano's top matching notes, so pointing works on the device too.
  - **Enlarge:** click the photo to show it full width.
  - **Memory only:** only the latest frame is kept, in memory. It is replaced by the next photo and never saved.
- **CONTRACT CHANGE in `src/types.ts`:** optional and backwards compatible, approved in the 27 Nov session.
  - `Part.box?` and `Fastener.box?`: `Box = [ymin, xmin, ymax, xmax]` in 0..1000 (Gemini's convention), relative to the photo the item was seen in.
  - `SceneUpdate.focus?: string[]`: ids the answer is about.
  - The header comment now says looks are user-confirmed.
- **Schema and prompts:**
  - `BOX` was added to `PART` and `FASTENER`, and `focus` to `SCENE_UPDATE_SCHEMA` (`src/scene/schema.ts`).
  - The first-look prompt asks for a box on every part and fastener. The look-again prompt asks for `focus`, plus a box on each returned item (`src/scene/prompt.ts`).
- **Parsing:**
  - `parseBox` in `src/scene/look.ts` clamps to 0..1000, orders the corners, and drops malformed or zero-size boxes.
  - `focus` follows renamed ids.
  - `mergeUpdate` keeps the newest box on `updateParts`.
- **Session:** new `session.lastPhoto` holds `{ frame, at, reason, marks, focus }`. Marks are built from the first scene, or from the update itself, before merge can rename ids, because the boxes belong to that photo.
- **UI:** `renderPhoto` and `focusIds` in `src/ui/render.ts`. In dev builds, `glance.previewPhoto(photo, focus)` draws a photo without a camera or a cloud call.
- **Tests:** `tests/photo.test.ts` (11).
- **Box accuracy eval (`eval/box-eval.test.ts`, 27 Nov):**
  - **Data:** 7 photos (6 from Wikimedia Commons, see `eval/photos/SOURCES.md`, plus a zoomed-out webcam-style copy), with hand-marked true boxes. `eval/draw_boxes.py` draws the true box in green and the model's box in red.
  - **First look (gemini-3.5-flash-lite):** every box found had its centre on the right part. IoU (overlap with the true box, 1.0 = perfect) was 0.85 to 0.94 for SSD, RAM, SIM tray, soleplate and the ThinkPad adapter; 0.61 for a small screw; 0.50 to 0.55 for the USB-C port, whose box is too tall; and 0.80 for the small, far-away port. It missed the iron's rating label.
  - **A dedicated "detect these items" call (box_2d format) was no better overall on these clear photos:** about 0.8 mean IoU, with a worse small screw (0.44). On a dim live photo it was much better; see the next item, where it is now used.
  - **gemini-3.8-flash** gave 500, 503 and 429 errors, so it was not compared.
- **Fixed (27 Nov), two bugs that put the highlight in the wrong place:**
  1. **Look again returned no box for a part Glance already knew** (the port test scored "not found"). The prompt said "do not repeat things already known", which conflicted with "return focus items with a box". The prompt now always returns focus items, including known ones in `updateParts` with the same id. Retested: the port box is back, with its centre on the port.
  2. **After a local Nano reply, the highlight went to the first part in Nano's notes** (for example "Phone body") instead of the part the question named. `focusIds` now picks the mark whose label shares the most words with the question ("where is the charging port?" picks "USB-C charging port"). Generic words like "screw" or "phone" need a second word to count. It falls back to Nano's top note only when that note is itself a part on the photo.
- **Changed (27 Nov): boxes now come from their own "locate" call.**
  - **Live report:** on a dim 720p webcam frame of a chronograph watch, the app first called the top-right push button "push button" (correct). After a look again it put the "crown" box on that same push button.
  - **Cause:** the frame was cleaned of the UI overlay and run through the eval (photos `watch-dim.jpg` and a contrast-boosted `watch-bright.jpg`; the team member's own photo, not committed). The one big Scene Map call boxes the right objects but under the wrong names: it put "crown" on the top pusher and "upper pusher" on the crown, 0 of 4 correct. Given the names, the separate detect call got 4 of 4 centred on the right part. Brightening the frame made little difference.
  - **Fix:**
    - New `locate(model, frame, items)` in `src/scene/look.ts`, plus `locatePrompt` (`src/scene/prompt.ts`) and `LOCATE_SCHEMA` (`src/scene/schema.ts`). The call sends the photo and a numbered list of names; replies map back to ids by exact label, then by number.
    - Duplicate names are sent with their "where" text.
    - New optional `SessionDeps.locate`, wired in `src/main.ts`. After a first look (all parts and fasteners) or a look again (focus items first), the session runs it **in the background**: the spoken answer is not delayed.
    - While it runs, the photo shows "marking parts…" and no boxes, so a wrong box never flashes up. If the call fails, the look's own boxes are used.
    - New `session.whenBoxed()` and `LastPhoto.locating`.
  - **Cost:** one extra small cloud call per photo (the same image plus a short list). The savings meter counts it as kind `locate`: in calls and price, but not as another photo, and not in the "cloud-only" baseline.
  - **Real pipeline results** (variant `loc-lite`: first look, then locate on the app's own part names):
    - Phone port: 0.55 → 0.81.
    - Dim watch: crown and top pusher both right, where before both were wrong.
    - Brightened watch: still wrong. That first look named the top pusher "crown" and listed no pusher, so locate found the wrong thing under that name. **Not solved:** if the first look misnames a small part, locate cannot fix it. A closer, better-lit photo is the user-side fix.
  - **Tests:** `tests/locate.test.ts` (7).
- **Changed (27 Nov): the safety step fits the item.** The live watch test was told to "unplug the charger" from a watch. Step 1 (`src/scene/prompt.ts`) and the guide's safety line (`src/guide/prompt.ts`) now depend on the item:
  - **Powered device you open:** shut down, unplug, disconnect the battery. Unchanged and still mandatory.
  - **Wall-plugged appliance:** unplug and let it cool.
  - **Nothing to plug in (watch, bag, bike):** never mention a charger; give a fitting check instead.

### Beyond repairs, more context for Nano, the highlight follows the instruction
- **Live report (fire extinguisher):** Glance chose the right extinguisher but could not explain how to use it. It also never boxed the safety pin or lever it told the user to pull, and Nano "looked lost".
- **Causes:**
  1. **The cloud prompt was repair-only.** It said "repair guide" and gave laptop examples, and it never required the parts a step tells you to touch to be listed. So the pin had no box.
  2. **The highlight after a local reply matched only the question's words.** It ignored what Glance had just said and the current step.
  3. **Nano only saw the 4 best search hits plus the current step,** never the whole job.
- **Changes:**
  - **Cloud prompts (`src/scene/prompt.ts`)** cover repairing, using, setting up, cleaning and maintaining.
    - When the photo shows several similar items, the first look names them and plans for the one that fits.
    - Parts must include every control or label a step mentions (examples: an extinguisher's pin, lever, valve wheel, horn; an appliance's dial, door, filter). A step that names a part must list its id.
    - In a look again, a part the answer tells you to touch must be in `focus`.
    - The safety step 1 has a line for using safety equipment.
  - **CONTRACT CHANGE (optional, backwards compatible):** `SceneMap.notes?` and `SceneUpdate.notes?` (`Note = { q, a }`, in `src/types.ts`) hold questions a beginner is likely to ask, answered ahead by the cloud.
    - The first look writes 10 to 20 of them, each look again up to 8 more. They cover what each part is for, mistakes, what not to do, and label text.
    - `ChunkKind` gains `'note'`, and they are chunked for search (`src/rag/chunk.ts`).
    - `parseNotes` keeps at most 25 per reply. `mergeUpdate` replaces an older note that has the same question and keeps 40.
  - **CONTRACT CHANGE (optional):** `GuideInput.sheet?` (`src/contracts.ts`). `buildSheet(scene)` in `src/guide/prompt.ts` writes the whole job, at most 3,600 characters (about 900 tokens of Nano's roughly 9k): every step, every part with where it is, hazards, what is still unsure, and the notes. Nano gets this sheet plus the 4 closest notes in full. It may answer from the sheet.
  - **Highlight (`focusIds` in `src/ui/render.ts`),** in order:
    1. the part the question names;
    2. the part Glance's reply names ("pull the safety pin" highlights the pin);
    3. the parts of the current step;
    4. Nano's top note.
- **Tests:** `tests/notes.test.ts` (10).

### Fixes from a live run (fire extinguishers and a Bosch dryer)
These were found by running the real app with real models on three phone photos: two extinguishers, a single CO2 extinguisher, and a Bosch machine.
- **A question or button press while Glance was speaking was silently dropped.**
  - `run()` dropped any action while the previous one was still finishing its speech. Prev, Next and Take photo were also disabled while Glance talked, and the "Take photo" offer was hidden while Glance was saying "press Take photo".
  - Now `run()` waits up to 3 s for the speech to wind down (`src/main.ts`). Controls are disabled only while a model or the cloud is actually working (`working`), and the page re-renders when speech starts or stops.
- **The opening line ran together:** "This looks like Two wall-mounted… right.. First, Fire hazard… Step one." New `introLine()` (`src/guide/session.ts`) gives "This looks like two wall-mounted… Safety first: … Step one: …". Common opening words are lower-cased, but brand names are not.
- **Wrong item believed (a dryer called a washing machine).** The first look took the user's words ("wash my clothes") over the panel, which reads Cotton Dry, Iron Dry, AutoDry.
  - The first-look prompt now identifies the item from what it sees (brand, labels, program names). If the goal assumes the wrong item, it says so in `device` and `unsure`, and step 1 explains it.
  - A look again can correct the item through the new optional `SceneUpdate.device`, merged in `mergeUpdate`.
  - Retested live: "Bosch Serie 4 tumble dryer… it cannot wash clothes with water", with drying steps.
- **A manual Take photo sent a generic question.** With no offer pending, it now carries the user's last question, if one was asked in the last 3 minutes.
- **The pin was not boxed on the new photo, so "what do I pull out first?" highlighted the whole extinguisher.**
  - A look again only boxed what its answer was about. Now the locate call also asks for the parts of the current and next step, by their known names.
  - Highlight ties ("safety pin" matched both "Safety Pin and Seal" and "Valve Wheel and Safety Pin") now go to the label with fewer extra words.
  - Retested live: "Safety Pin and Seal" lights up on the CO2 photo, on the pin and seal.
- **The "Looking at the scene…" pill stayed up while the answer was spoken.** It now clears when the look's answer arrives.
- **Still open, seen in the run:**
  - **The local model can be confidently wrong when the user challenges a fact.** "Is this even a washing machine?" got "Iron Dry and Cupboard Dry are washing programs." It should have asked to look.
  - **Glance doesn't notice a changed photo by itself** in photo mode. The user has to press Take photo.
  - **With nothing highlighted, every box shows its label,** and the labels overlap.

### Camera off / use a photo you already took
- **What it does:** **Use a photo** (next to Start camera, and on the camera view as **Change photo**) lets the user pick an image file instead of using the live camera. Picking one turns the camera off.
  - **Turn off camera** stops the camera without picking a photo.
  - **Remove photo** goes back to the start screen.
- **What is sent:** in photo mode, Start and every **Take photo** or "ready" send the uploaded photo, with the flash but no countdown. The look-again offer reminds the user to press Change photo first if they want to send a different picture.
- **Privacy:** the photo is resized like a camera frame (longest side 1280, JPEG at 0.85) and kept in memory only. It is replaced by the next photo and never saved, the same as camera frames.
- **Code:**
  - `frameFromFile` in `src/camera.ts`.
  - The `ui.source` field (`'none' | 'camera' | 'photo'`) replaces `ui.cameraOn`, and `visibleCamera.capture` follows it (`src/main.ts`).
  - Markup in `public/index.html` (`photoBtn`, `photoInput`, `photoView`, `camTools`) and styles in `public/app.css`.
- **Checked in the browser:** with an injected test image, the photo shows, the buttons appear, Start becomes available, and Remove photo restores the start screen. No cloud call was made.

### Resume later (saved sessions)
- **What it does:**
  - Progress is saved automatically, 1.5 s after each change: goal, scene notes, current step, the conversation text and the look count. **Photos are never saved.**
  - On the next visit, a "Continue: <goal>, step 3 of 8, saved 2 h ago" card offers **Resume** or **Start fresh**.
  - Resume takes no photo. It re-indexes the saved notes on the device and says "Welcome back. You're on step N of M".
  - A chip shows where the save landed.
- **Two stores (`src/store.ts`):**
  - **This browser** (localStorage): instant, and works offline.
  - **Firestore** at `users/{uid}/sessions/{id}`, under the anonymous user id.
  - Saving to one never blocks the other. On load the newest copy wins, and sessions older than 7 days are not offered.
  - Firestore calls time out after 6 s, because writes never resolve while offline.
- **Session:**
  - `session.restore(saved)` and `session.goal` are new.
  - The restored session keeps its saved id, so later saves overwrite the same record.
- **Rules:** new `firestore.rules` lets each anonymous user read and write only their own sessions. `firebase.json` now points at it.
- **NOT DEPLOYED.** Before Firestore saving works:
  1. Enable Anonymous sign-in: Authentication, then Sign-in method, then Anonymous.
  2. Deploy the rules, but merge in anything Airlock needs first. The project is shared, and deploying replaces *all* Firestore rules.

  Until then, saving falls back to this browser, and the chip says so.
- **Privacy note:** saved conversation text in Firestore is visible to anyone with console access to the project, but photos never are.
- **Tests:** `tests/store.test.ts` (9).
- **Checked in the browser:** with a sample session, Resume showed steps 1 and 2 done and step 3 current, spoke the welcome line, and "next" went to step 4 and saved it.

## Session API changes (`src/guide/session.ts`, not the frozen contracts)
- New: `pendingLook: PendingLook | null`, `takeLook()`, `skipLook()`, `lastPhoto`, `goal`, `restore(saved)`, `whenBoxed()`; optional dep `locate`.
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
