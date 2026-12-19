---
name: openbacklot-lyric-mv
description: Craft guide for beat-synced music videos, lyric-motion edits, and rhythm-driven montages in OpenBacklot (OB). Use when cutting footage to a song, aligning lyrics, or designing beat-matched visual arcs.
license: MIT
---

# OpenBacklot Lyric Sync & Beat-Cut MV Craft Skill

Use this skill alongside connected `openbacklot` MCP tools when producing music-driven edits, lyric-synced montages, or short-form MV cuts.

> **Boundary**: Follow live OpenBacklot MCP schemas and receipts (`manage_project(action="analyze_song")`, `compose_episode(action="edit")` lyric/music operations, and `open_workbench` for interactive fine-tuning). Always inspect real beat/lyric timing instead of guessing timestamps.

## 1. Song-Structure-Driven Arc

Before placing clips, analyze the track (`analyze_song`) and map the edit to musical sections:
- **Intro / Verse (Low Energy)**: Longer shot holds (2.0–4.0s), calmer camera motion, wider establishing or atmospheric portraits that set mood and color palette.
- **Pre-Chorus / Buildup**: Gradually shorten clip durations (1.2–2.0s) and introduce directional motion or tighter framing leading into the drop.
- **Chorus / Drop (Peak Energy)**: Snap cuts onto strong downbeats or snare hits (0.6–1.5s), pair with high-contrast visuals, motion accents, or expressive close-ups.
- **Outro / Tag**: Release cutting speed back to a lingering final image (2.0–3.5s) that resolves on the music tail.

## 2. Beat & Lyric Synchronization

- **Cut on Musical Phrase Boundaries**: Align clip transitions to detected downbeats/bars rather than arbitrary half-second intervals. If a visual action has an impact peak (jump, turn, light flash), align the **peak motion** to the beat rather than the clip start.
- **Lyric Readability**:
  - Keep lyric overlays clear of faces and subjects; use consistent typography and high contrast against shifting footage.
  - Match lyric entry strictly to vocal onset (`LRC` / aligned word timings) so lines never lag behind the singer.
- **Avoid Micro-Flash Fatigue**: Unless the user explicitly asks for rapid flash-cuts, keep clips ≥ 0.45s so the viewer can register each image.

## 3. Visual Cohesion Across Mixed Footage

- **Unified Grade & Aspect**: Lock a single target `ratio` (`9:16` for vertical feeds, `16:9` for widescreen) and a consistent `grade` across mixed clips so disparate sources feel like one music video.
- **Energy & Color Progression**: Group clips by visual brightness and motion intensity—avoid alternating dark static shots and bright chaotic shots randomly within the same phrase.

## 4. Review & Delivery Checks

1. Scrub the **pre-chorus → chorus transition** first: if the biggest musical hit lands off-beat by even 0.15s, adjust the cut point before tuning minor verse clips.
2. Verify lyric timing at the start, chorus peak, and final phrase.
3. For repeatable MV formats, save the cutting rhythm as a **Blueprint** or package reusable title/lyric motion templates and SFX transitions as an **Asset Pack**.
