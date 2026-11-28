# Branch `apratim-ui`: what it gives us

Built on `fix/ui-talk-bugs` at `775b20f`, so it has that branch's UI, Kokoro voice and Android app. On top, it adds the job logic from `apratim` and fixes found on the extinguisher photos. Nothing is pushed.

## Why
A test on `fix/ui-talk-bugs` and `ui-talk-screen` with the two-extinguisher photo (powder on the left, CO2 on the right) turned up these problems:
- **The photo vanished after the loading screen.** It came back only after a cloud look, and only on that step.
- **"I'm using the CO2 one" was ignored.** The first look planned for one extinguisher, and nothing could switch the plan.
- **"Does the CO2 one have a safety pin?" got "no".** It does: its own label says "remove safety pin". The notes Nano had were for the other extinguisher, and nothing stopped Nano from stating "not there" as fact.
- **"Where is …?" always cost a cloud call,** even for a part already boxed.
- **Glance never offered a photo** when one would have helped.

## What changed
- **Several similar items, one plan each.** CONTRACT CHANGE, optional and backwards compatible:
  - `SceneMap.choices?`, `chosen?`, `chosenByUser?`, `Part.of?` and a new `Choice` type in `src/types.ts`.
  - When the photo shows several similar items, the first look writes a short plan for each one (at most 3), with its own parts and notes. `src/scene/prompt.ts` and `CHOICES` in `src/scene/schema.ts` cover this.
  - The intro asks "Which one are you using, the powder extinguisher or the carbon dioxide extinguisher? Until you say, I'll go with …".
  - `matchChoice` (`src/guide/focus.ts`) matches the user's words on the device ("the CO2 one", "carbon dioxide", "the red one"). It only uses words that belong to one item, and it ignores comparisons ("which one should I use?").
  - The steps switch with no cloud call, and Glance reads the new step one. If the user also asked something, the question goes on to Nano with the new plan.
  - The job sheet, search chunks and notes contain only the chosen item's parts and notes (`activeNotes`, `partsInUse`, `itemsLine`).
- **Locate by name** (from `apratim`). `locate()`, `locatePrompt` and `LOCATE_SCHEMA`:
  - After the first look, one small cloud call boxes the items and the plan's parts by their own names. These boxes have ids and replace the goal-free `findParts` boxes from the loading screen.
  - A new photo boxes the parts of the current and next step.
  - Moving to a step whose parts aren't boxed yet boxes them.
- **The photo always shows** (`src/ui/talk.ts`, `.hero-photo` in `public/app.css`):
  - Wide screens: the photo sits in the left column above the step card. Phones: it sits above the step.
  - Tap the photo to open it larger. "All parts" shows every box.
  - The caption says what is marked and who picked it: the cloud, this device, or the step.
- **Highlights are picked on the device** (`pickMarks` / `defaultMarks` in `src/guide/focus.ts`, `shown()` in `src/guide/session.ts`). The order is:
  1. the part the question names;
  2. else the part the reply names;
  3. else the previous highlight, for "it" or "that";
  4. else the item named.

  Some details:
  - Another item's parts are never picked.
  - The item's name ("CO2") doesn't pick a part ("CO2 horn").
  - Equal matches light up together (up to 3).
  - With no answer to show: the items until the user picks one, then the current step's parts.
- **No cloud call for a part that is already boxed.** A location question ("where…", "what do I pull") whose part is boxed is answered on the device, and the photo shows the part. If Nano wanted to look, Glance says "It's highlighted on the photo: the …, <where>".
- **Photos are offered, never required:**
  - **Nano** has a new optional `photo_hint` (`GUIDE_SCHEMA`, `GuideReply.photo_hint`). The prompt says never to call a part "not there" just because the notes don't mention it: say "not sure" and offer a photo. If the user doubts an answer, don't repeat it as fact.
  - **The earlier photo can't answer, or the question is about how things are now:** Glance says "If you send a photo of X, I can check" and carries on. It no longer waits on the camera.
  - **A question about a part that isn't on the photo** gets the same offer.
  - **"Done"** moves on at the user's word with no cloud call, and offers a photo to check.
  - The talk screen shows the offer as a card with "Take photo" and "Not now". The photo goes with the offer's question (`lookNow({ lookFor, question })`).
- **A manual photo carries the last question** (from `apratim`). Pressing the camera with no offer sends the user's last question, if one was asked in the last 3 minutes.
- **Item identified from its labels, and a correction from a later look** (from `apratim`):
  - The first look reads labels and program names first (example: a dryer that the goal calls a washing machine).
  - `SceneUpdate.device?` lets a look again correct the item. If the user says they are using a different item, it rewrites the steps from 1.
- **Removed:** `src/ui/local-focus.ts` and `ctx.photoMarks`. Their logic moved to `src/guide/focus.ts`, and the session now holds the boxes.

## Checked
- Tests: 131 pass, 5 skipped (`tests/focus.test.ts` is new; the photo-request tests in `tests/guide.test.ts` were updated for offers). Typecheck is clean.
- Real cloud, two-extinguisher photo (`eval/choices-eval.test.ts`; the photo is read from where it is):
  - **The plans:** two of them (powder 7 steps, CO2 6). 11 boxes, all by name.
  - **"I'm using the CO2 one":** switched with 0 cloud calls.
  - **"What do I pull out first?":** "pull out the safety pin…", with the CO2 pin marked; 0 cloud calls.
  - **"Does the CO2 one have a safety pin?":** "Yes, it does", with the pin marked.
  - **"Is there a pressure gauge on it?":** the CO2 one has none, plus a photo offer.
  - **"How far should I stand?":** about two to three metres.

  Those answers came from a cloud stand-in for Nano.
- In Chrome, with real Nano: the photo stays up through the first look, both items are marked, the switch works, and "where is the safety pin?" marks the CO2 pin on the device. Nano took about 20 s per answer on this machine.

## Still open
- The steps from a look again replace the chosen item's steps. They are lost if the user switches item and back.
- A choice can be undone only by naming the other item.
- Not ported from `apratim`: the savings meter, voice commands handled by rules, and saved sessions.
