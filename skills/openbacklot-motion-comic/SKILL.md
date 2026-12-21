---
name: openbacklot-motion-comic
description: Produce motion comics (漫剧) in OpenBacklot by validating full-episode original panels and dialogue pacing first, using local 2.5D camera motion for establishing/reaction shots, and reserving AI video generation for key action or lip-sync shots.
license: MIT
---

# OpenBacklot Motion-Comic Production Skill

Use this skill for anime, guofeng, cyberpunk, or comic-panel serialized episodes (`specialty="comic"` or `motionComic=true`).

## 1. Panel-First Validation Flow
1. Lock art style, line-art weight, lighting palette, and character sheets in `director` + `assets`.
2. Create the production plan with `production_plan(action="propose", template="delivery", episode=1, motionComic=true)`.
3. With `firstFrame=false`, use slates to test timing only. Missing art stays unverified. Never commission missing panels without authorization.
4. Inspect `production_plan(action="status").motionComic` using `routes`, `checks` and `timing` to check panel color/luminance continuity, dialogue duration overflow, and per-shot motion routes.

## 2. Smart Cost Split (Local 2.5D vs AI Video)
- **Local 2.5D (`attach_media` with `static25d`)**: Use for establishing backgrounds, dramatic still reveals, subtle push/pull/pan reactions, and narration shots ($0 inference cost).
- **AI Video Generation**: Consider authorized generation for fight choreography, continuous body motion, camera orbits, or frontal close-up lip-sync shots.
- Fix overflowing dialogue in the storyboard draft or voice take before rendering final video.
