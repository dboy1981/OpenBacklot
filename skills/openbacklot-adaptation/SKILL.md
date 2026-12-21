---
name: openbacklot-adaptation
description: Break down a reference video, URL, or story outline into its dramatic causality chain (motivation -> trigger -> reaction -> outcome), propose original adaptation directions, and compile an editable OpenBacklot project. Single source of truth for both Agents and OpenBacklot's adaptation backend.
license: MIT
---

# OpenBacklot Reference Breakdown & 1-to-N Adaptation SOP

Core rule: **Adapt dramatic craft, never clone or face-swap.** Keep the dramatic causality chain, emotional contrast, reaction timing, and camera rhythm; replace cast, setting, dialogue, and visuals with 100% original assets. Reference footage stays strictly in temporary cache and is rejected by fingerprint from entering project media.

## Phase 1: Reference Breakdown (拉片)
1. Ingest a local video or verified URL via `manage_project(action="adapt_analyze", ...)` to reuse existing same-source analysis under `.adaptations/<sourceHash>/`.
2. For videos up to 10 minutes, inspect `analysis.mediaSummary` for `cuts`, `rhythm`, `sound` and any measurement limits. With `cutTiming: "pts-us"`, keep all decimal places when seeking in seconds. Check `cutCandidates` against the footage for same-camera jumps or rapid movement. They do not count toward shot totals. Keep explicit `sourceStart` and `sourceEnd` beat annotations separate from detected cuts. Never invent plot events from duration alone.
3. Extract a structured causality chain:
   - `motivation`: What each core character (max 5) wants at the opening beat.
   - `trigger`: The inciting action, line, or prop reveal that breaks equilibrium.
   - `reaction`: Visible emotional/physical reaction and escalation beats with timestamps.
   - `outcome`: Twist, payoff, or cliffhanger hook.
4. Separate observations from inference. Give just one direction when requested, otherwise compare original alternatives (e.g., modern suspense, period intrigue, cyber motion-comic), explicitly naming `keptStructure` (which causality and pacing beats remain) and `changedWorld` (new setting/cast/hook).

## Phase 2: 1-to-N Branch Screenwriting (保核换壳)
1. Call `manage_project(action="adapt_draft", ...)` to create an independent adaptation branch (`runId`) under the same reference source — or fork an existing branch (`duplicateFromRunId`).
2. Keep every beat causally closed: every reaction must follow an observable trigger, and dialogue length must fit shot duration budgets.

## Phase 3: Compile into OpenBacklot Project
1. Call `manage_project(action="adapt_compile", ...)` to create a fresh OpenBacklot project pre-populated with original draft, character sheet skeleton, storyboard skeleton, creative preferences, and `adaptationMeta`.
2. Hand off to `openbacklot-short-drama` or `openbacklot-motion-comic` for visual lock, shooting, review, and final mastering.
