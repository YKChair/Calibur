# CALIBER — System Architecture

## Tech stack
Single-file web app: HTML + CSS + vanilla JavaScript in `index.html`. No frameworks, no build step, no server — which means free hosting on GitHub Pages and nothing to maintain. All data lives on your device in two browser databases: **localStorage** (game state, logs, settings) and **IndexedDB** (photos and proof videos, which are too big for localStorage).

## Data schema (localStorage key `caliber_v2`)
- `profile` — name, level, xp, gold, tier (E→D→C→B→A→S)
- `attrs` — STR / VIT / AGI points (each +1 per tagged quest completion)
- `quests` — quest definitions (name, type habit/training, attribute, XP, gold)
- `questLog` — per-date list of completed quest IDs
- `penalty` — lockout flag, set when a previous day's log was incomplete
- `exams`, `proofs` — promotion history + proof-video metadata (video blobs in IndexedDB)
- `foods`, `quickFoods`, `baseline` — energy tank entries, tap shortcuts, daily macro targets
- `debuffs`, `debuffTags` — symptom events (date, hour, tag)
- `weights` — weekly body-weight entries
- `ai` — chosen persona, optional API key, all stored locally only

## How each system works
**Leveling.** Each level needs `100 + (level−1)×25` XP. Tiers unlock exams at levels 10 / 20 / 32 / 45 / 60. Unchecking a quest claws back its rewards (no farming).

**Penalty Quest.** On every app open, if the last day you opened the app had an incomplete quest log, the red lockout screen appears and blocks everything until the 4-minute plank timer runs to 00:00 (aborting resets it).

**Promotion Exam.** A 3-part STR/VIT/AGI workout that scales with tier. The camera records one continuous take via the browser's MediaRecorder (~1.2 Mbps, compact webm), and the video is stored on-device in IndexedDB as a proof token — never uploaded. **Camera only works on the hosted https link, not when opening the file directly.**

**Feed Me.** Computes your remaining macros, filters a built-in recipe table to what fits, ranks by protein gap and calorie fit, and excludes ingredients flagged by your debuff correlations.

**Analyze Status.** Real statistics, not canned text: for each debuff, it computes what fraction of debuff days were preceded (same day or day before) by each food tag — dairy, gluten, sugar, fried, caffeine, alcohol, late-night. Reports anything ≥40% with sample size, and reminds you correlation ≠ causation.

**Weight Calibration.** Weekly entries plot on the neon chart; the trend (kg/week) is compared to your goal (cut −0.4, maintain 0, bulk +0.25). If you're off target, the calorie baseline auto-adjusts ±100 kcal (protein held, carbs/fat absorb the change), which immediately reshapes the Energy Tank and Feed Me suggestions.

**System AI.** Four scripted personalities run fully offline. If you ever paste an Anthropic API key in Settings (⚙), chat switches to real Claude responses with your live stats as context; the key never leaves your device.

## Limits to know
- Data is per-device and per-browser. Clearing site data erases everything.
- Phone "Add to Home Screen" makes it feel like a native app.
- Publishing/updating: see PUTTING-IT-ONLINE.md — upload the new `index.html` to GitHub and the site updates.
