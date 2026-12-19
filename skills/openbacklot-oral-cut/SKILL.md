---
name: openbacklot-oral-cut
description: Craft guide for talking-head and oral video rough-cuts, pause/retake pruning, B-roll insertion, and kinetic caption packaging in OpenBacklot (OB) pure-edit projects.
license: MIT
---

# OpenBacklot Talking-Head & Oral Cut Craft Skill

Use this skill alongside connected `openbacklot` MCP tools when editing raw talking-head, vlog, commentary, tutorial, or podcast-clip footage in an OpenBacklot `mode="edit"` project.

> **Boundary**: Follow live OpenBacklot MCP schemas and receipts (`manage_project(action="create", mode="edit")` and `compose_episode(action="oral_cut" | "edit")`). Never fabricate timestamps or claim audio/visual checks you did not inspect.

## 1. Workflow Order (Transcript First, Polish Last)

1. **Ingest & Analyze First**: Start with `compose_episode(action="oral_cut", oral={mode:"analyze", sources:[...]})` (or transcript recognition on the edit timeline) so every cut is grounded in word-level timestamps.
2. **Prune Mechanical Friction Only**:
   - Remove obvious dead air (>0.6s silence without reaction), false starts, and identical retakes (keep the clearest, highest-energy take).
   - **Flag, don't silently guess**, when two takes differ in numbers, negations, or factual claims—ask the user or surface both takes clearly.
3. **Protect Semantic & Emotional Pauses**:
   - Keep natural 0.25–0.45s pauses after rhetorical questions, punchlines, or key numbers so the delivery sounds human rather than breathless.

## 2. Visual Variety & B-Roll Pacing

- **Beat Changes Every 4–7 Seconds**: Avoid static talking-head monotony by alternating subtle punch-in framing (e.g. 1.08–1.15x crop on emphasis sentences), picture-in-picture diagrams/screenshots, or clean `webMotion` callout cards (`metric_counter`, `feature_showcase`, `lower_third_callout`, `knowledge_stage`).
- **Split-Screen Knowledge Layout (Zero Custom Scripts)**:
  - Use `cutPlan: { op: "sample", id, grid: true, detectBounds: true, splitHalves: true }` to inspect portrait vertical proportions and dual-subject image crop/center coordinates natively.
  - Use `cutPlan: { op: "patch", changes: [{ op: "set_all", kind: "video", shiftY: 0.21, captionPosition: "bottom" }] }` to shift the talking head cleanly to the bottom band and move captions below the chin in one call.
  - Use `template: "knowledge_stage"` (`placement: "overlay"`, `stage: { heightRatio: 0.535, layout: "loupe" | "compare" | "checklist" }`) for museum-style upper visual stages, magnifier loupes, side-by-side VS comparisons, and timed checklists.
  - When preparing platform release packs for split-screen videos, use `coverStyle: "split_bottom"` (or `coverPlacement: "bottom"` + `coverBadge: ""`) so bold cover titles stay in the bottom safe band without covering the host's face.
- **Visual Proof Over Decoration**: Insert B-roll or screenshots at the exact clause where the speaker references a product, chart, or step—not randomly mid-sentence.
- **Cut on Breath & Motion**: Prefer cutting right after a word completes and before the next inhale, avoiding clipped plosives or mid-word jumps.

## 3. Captions, Callouts & Sound Polish

- **Readable Kinetic Captions**:
  - For 9:16 vertical clips, keep `maxCharsPerLine` around 12–16 (Chinese) or 22–30 (English) and place captions in `bottom` or `lower_third` safe area.
  - Highlight only 1–2 load-bearing keywords per sentence via `emphasisWords`—highlighting everything highlights nothing.
- **Audio Clarity**:
  - Keep voice intelligible over any background music (`ducking="speech"`, conservative BGM volume around `0.10–0.18`).
  - Verify transitions around splice points so there are no abrupt breath clips or sudden room-tone drops.

## 4. Packaging & Reuse

- When the user settles on a recurring channel style (caption preset, intro/outro motion template, blueprint rhythm, or signature SFX), save them to `~/.openbacklot/library` or export an **Asset Pack** (`.obpack.zip`) so every future talking-head episode reuses the exact same look in one step.
