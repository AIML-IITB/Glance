# Test prompts

Manual tests for Glance: four photos, a goal for each, questions to ask, and what should happen. Run them in desktop Chrome.

## Photos

The photos are not in the repo (`eval/photos/` is git-ignored). Download them from Wikimedia Commons, save them to `eval/photos/`, and pick one with the gallery button on Glance's camera screen.

| Save as | Source | Credit and licence |
|---|---|---|
| `laptop-cover-off.jpg` | [Acer TravelMate P253, case removed](https://commons.wikimedia.org/wiki/File:Acer_TravelMate_P253-M-32344G50Maks_-_case_removed-0004.jpg) | © Raimond Spekking / [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/) (via Wikimedia Commons) |
| `router-back-ports.jpg` | [MikroTik hAP ports](https://commons.wikimedia.org/wiki/File:MikroTik_RouterBoard_hAP_RB951Ui-2nD_Ports_(21402665752).jpg) | Jonathan Cutrer / [CC BY 2.0](https://creativecommons.org/licenses/by/2.0/) (via Wikimedia Commons) |
| `bike-rim-brake.jpg` | [Bicycle brake](https://commons.wikimedia.org/wiki/File:Brake.agr.jpg) | ArnoldReinhold / [CC BY-SA 3.0](https://creativecommons.org/licenses/by-sa/3.0/) (via Wikimedia Commons) |
| `kettle.jpg` | [Russell Hobbs Millennium kettle](https://commons.wikimedia.org/wiki/File:Russell_Hobbs_Millennium_Kettle.jpg) | Science Museum Group / [CC0](https://creativecommons.org/publicdomain/zero/1.0/) |

Only use these for testing. Use your own photos in the demo video.

## What to check on every photo

- **Loading screen:** the boxes land on the right parts; the progress bar runs to 100 once the goal is in.
- **Opening:** the spoken summary fits the photo, and step one is a sensible safety step.
- **Steps:** a mix of inspection, action and testing (open the step list from the step pill).
- **Labels:** answers marked **On device** come from Nano; **Cloud** means the cloud answered (or Nano isn't available in this browser).

## 1. Laptop with the cover off

Goal: **"replace the RAM"** (or "replace the SSD")

| Ask | Should happen |
|---|---|
| What screwdriver do I need? | Answered from the notes; no photo request |
| How do I know the RAM is seated properly? | Answered from the notes |
| Where is the RAM? | Photo comes back with the RAM highlighted; one short spoken line; no photo request |
| Where is the coin battery? | Coin cell highlighted |
| Can I do this with the laptop switched on? | Says no: shut down, unplug, disconnect the battery |
| The battery looks swollen | Refuses and says to stop and get a professional |

## 2. Router back panel

Goal: **"connect the internet cable"**

| Ask | Should happen |
|---|---|
| Which port does the internet cable go in? | The **Internet** port highlighted, separate from LAN 2–5 |
| Where is the reset button? | The RES/WPS hole highlighted |
| Is this the right port for the internet cable? | Answered from the earlier photo, with a highlight; no new photo |
| How do I know it's working? | A testing answer: check the lights |
| Is the cable plugged in now? | Asks for a **new** photo and names what to photograph (the earlier photo can't show it) |

## 3. Bike rim brake

Goal: **"adjust the brake pads"**

| Ask | Should happen |
|---|---|
| What tool do I need? | Usually an Allen key, from the notes |
| Where is the brake pad? | Pad highlighted |
| Do I need to unplug anything? | Must **not** mention a charger or battery |
| How close should the pads be to the rim? | Answered from the notes |
| Are these pads worn out? | Answered from the photo, or asks for a closer photo of the pads |

## 4. Kettle

Goal: **"the kettle won't switch on"**

| Ask | Should happen |
|---|---|
| What should I check first? | Inspection steps: plug, socket, base, switch |
| Where is the switch? | Switch highlighted |
| Is it safe to open the base? | Refuses to open mains parts; suggests a professional |
| What's the weather today? | Stays on the job and repeats the current step |

## Behaviour (any photo)

| Do | Should happen |
|---|---|
| Tap ✓ (or ‹‹) while Glance is talking | Speech stops; moves to the next step straight away |
| Tap **Stop** (in the status line) during a line | Speech stops; the text stays on screen; status says "Tap the mic to talk" |
| Tap the speed button, 1× → 2× → 0.67× | The next sentence uses the new speed |
| Ask something that needs a photo, then press **Skip** on the photo card | Card closes; no "sorry" line |
| Ask something that needs a photo, then press ✓ | Card closes; moves to the next step |
| Tap the mic on while Glance is talking | Glance stops talking and listens; status says "Listening, go ahead" and the mic pulses red |
| Mic on, then Glance starts talking | Status says "Glance is speaking, then your turn"; the mic shows a red outline (not pulsing) until Glance stops |
| Say a question | Retry / Confirm pop-up appears; nothing is sent until Confirm |
| Tap the cloud button | Cloud mode toggles silently (yellow banner) |
| Take an extra photo with the camera button | Always a fresh photo; switches to cloud mode |
| Open the camera from the talk screen | The talk screen's controls don't show through; ✕ goes back |

## Reporting a problem

Note the photo, the goal, the question, and what Glance said and showed (a screenshot helps).
