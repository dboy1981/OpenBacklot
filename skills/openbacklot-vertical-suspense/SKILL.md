---
name: openbacklot-vertical-suspense
description: Craft guide for producing 9:16 vertical suspense micro-dramas in OpenBacklot (OB). Use when writing, storyboarding, shooting, or editing vertical suspense / twist short dramas with OpenBacklot MCP tools.
license: MIT
---

# OpenBacklot Vertical Suspense Micro-Drama Craft Skill

Use this skill alongside connected `openbacklot` MCP tools when creating 9:16 vertical suspense or twist micro-dramas (typically 15–90 seconds per episode).

> **Boundary**: This skill only guides **storytelling, pacing, framing, and review craft**. Always follow live OpenBacklot MCP schemas, receipts, `get_plan`, and `get_writing_guide` for workflow steps, permissions, and approvals. Never invent tool parameters or bypass user confirmations.

## 1. Story & Hook Structure (9:16 Micro-Drama)

- **0–3s Opening Hook**: Open in-media-res with a concrete visual anomaly, prop clue, or physical reaction—never an expository monologue or slow establishing landscape.
- **Track Information Asymmetry**: Explicitly separate what the audience knows vs. what each character knows in `narrative_state` / `story_state`.
  - If the twist is meant to land at the ending, **do not leak the readable clue** (date, note, reflection, object) in earlier wide or medium shots.
  - Use silhouette, occlusion, or reverse angles to plant the clue without giving away the answer prematurely.
- **Ending Cliffhanger**: End the final 2–4 seconds on a clear physical reveal or reaction beat that poses an immediate question for the next episode.

## 2. Visual & Lighting Discipline

- **Single-Look Contrast**: Lock one primary cold/warm lighting contrast in the `style` asset (e.g., cold blue rain exterior vs. warm tungsten interior) and keep it consistent across all `scene` views.
- **Vertical 9:16 Framing**:
  - Keep faces and key props inside the center-upper safe zone (avoid the bottom 30% subtitle/UI area and top 14% status area).
  - Reserve extreme close-ups for high-value props or eye reactions; hold readable prop inserts for at least **2.0 seconds** so viewers can actually read them.
- **Blocking Continuity**: Before writing shots, lock character left/right orientation, hand occupancy (what each hand holds), and light direction in `blocking` so adjacent cuts never flip handedness or eye-line.

## 3. Sound & Pacing Craft

- **Sound Leads Picture (J-Cut Feel)**: Place diegetic sound cues (ticket punch, phone buzz, footsteps, lamp flicker, door click) 0.3–0.8s before the character turns or looks.
- **Breathing Pause Before Reveals**: Leave ~0.4–0.6s of visual hold / beat pause right before a twist reveal instead of cutting on every spoken syllable.
- **Minimal Music**: Prefer ambient room tone / rain / tension drone over continuous loud BGM; duck or drop BGM completely on the final reveal line or prop close-up.

## 4. Generation & Review Checklist

When inspecting takes via `inspect_review_media`:
1. **Clue Legibility**: If a prop carries text, a date, or a distinct mark, verify it is readable and consistent with the script—never approve garbled text on a hero prop.
2. **No Premature Reveal**: Confirm earlier shots did not accidentally expose the ending twist.
3. **Continuity Seam**: Check head/tail frames across adjacent shots (`evidence="seam"`) for prop handoff, wardrobe, and eyeline consistency.
4. **Reusable Assets**: If the user builds a great rain/tension SFX, custom HTML title card, or rhythm blueprint, suggest saving it to the local library or exporting an Asset Pack / Project Pack for future episodes.
