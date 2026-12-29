---
name: openbacklot-short-drama
description: Direct and produce 9:16 vertical short dramas in OpenBacklot with intentional opening beats, shot-reverse-shot continuity, cost-tiered video routing, and blind review before final delivery.
license: MIT
---

# OpenBacklot 9:16 Short-Drama Production Skill

Use this skill when producing serialized vertical short dramas (`9:16`) in OpenBacklot.

## 1. Pacing & Hook Architecture
- **First 3 Seconds Hook**: For a fast opening, try conflict or an unanswered question. Preserve intentional silence, slow reveals and long takes. Consult hook-doctor only on request.
- **Shot Length Budget**: One optional example uses 2.0–4.5s per shot for dialogue/reaction beats; hold key reveal props for at least 2.0s and keep 0.4–0.6s breathing pause before twists.
- **Continuity Locks**: Define character `appearance` and `costume_lock` in `assets` before generating any keyframes; use `tail_frame` for same-camera continuations. Across angles, reference action, eyelines and screen direction without locking the old composition.

## 2. OpenBacklot Execution Loop
1. Read live state via `openbacklot://project/<id>/snapshot` or `get_plan(resume=true)`.
2. Draft `director`, `outline`, `assets`, `episode`, and `storyboard` with `save_content`; use `edit_storyboard(action="batch")` to update multiple shots, reference slots, or prompt fields in a single revision.
3. Run `inspect_stage(kind="storyboard")` and resolve warnings before batch shooting.
4. Use `production_plan(action="propose", template="delivery", episode=1)` to check cost tiers and authorization boundaries before ordering videos.
5. Inspect every shot via `inspect_review_media(evidence="blind")` and record verdicts via `record_review` before `compose_episode`.

## 3. Cost & Quality Guardrails
- Keep establishing/transition shots on local 2.5D motion (`static25d`) or economical video tiers; reserve flagship video models for multi-character acting, close-up dialogue, and complex physical action.
- Never fabricate approval or bypass `approve_version` user confirmation.

## 4. Picture-Synced Sound Effects (按画面配音效)
- **When to use / skip**: Worth it on fights, chases, reveals, motion titles, and silent takes. Keep sparse on dialogue scenes so speech stays clear; when a take already carries synced foley, only fill missing hits to avoid double-taps.
- **Spot before adding audio**: Read cut points and title/callout entries straight from the current timeline. For in-shot impacts or moves, inspect coarse frames first, then sample fine frames around the contact (~0.08 s steps) to pick the exact contact frame and convert to output seconds. Keep cues sparse — accent only key beats, not every cut.
- **Align to the loudest transient**: Place `hit` / `boom` / `pop` / `ding` directly on the contact or entry frame. Lead swelling sounds (`whoosh`, `swish`, `riser`, `reverse`, `swell`) ahead of the cut or impact by their rise time (about 40%–50% of duration for `whoosh`, near full duration for `riser`/`reverse`). Use user-supplied realistic foley files for footsteps, glass, or blades rather than synthetic tones.
- **Timeline sync**: Apply cues via `compose_episode(action="edit")` (`sfxCues` in `settings`). Subsequent clip edits (`cut`, `remove`, `insert`, `move`, `copy`, `set`, `set_all`, `retime`) keep `sfxCues`, `callouts`, and `motionOverlays` aligned to their clips and warn when a deleted or trimmed clip drops or shortens them; preview at full speed before final export.

## 5. Film-Reference Style, Prop Turnarounds & Failure Triage
- **Align style via 2–3 reference films, then de-brand**: Propose 2–3 distinct reference directions (what to take, what to skip) or accept the user's pick, confirm with 2–3 representative stills before generating video, and **never** put film titles or director names into image/video prompts (avoids IP leakage and refusals). Translate the pick into concrete rules inside `director` / storyboard style: ≤3-colour palette cap, explicit material/exclusion bans (no neon, no glossy chrome, no baked-in HUD/text), aspect-adapted scale for `9:16` full-bleed (avoid casual `anamorphic` keywords that bake letterbox bars), and at most orthogonal mixing (1 film for look, at most 1 other for rhythm/sound).
- **Hero props & squad uniforms**: Recurring weapons, devices, helmets, or squad armour deform in motion if described only in text. Generate a neutral dark-gray (`#2B2D30`) front/side/3/4 turnaround sheet in `assets`, lock key first frames with it, and bind it as a reference slot.
- **Fix the right layer before re-rolling video**:
  - Prop/helmet morphs → add a `#2B2D30` turnaround sheet and re-lock the first frame.
  - Face blurs in action → tighten to 50mm/85mm MCU and slow camera motion.
  - Mid-shot stutter/teleport → cut secondary actions to one continuous physical intent.
  - Hidden letterbox/pillarbox bars (`M26` / `BLACK_BARS`) → repair locally with `attach_media(repairFromMediaId, localRepair={cropBars:true})` instead of regenerating.
  - Cross-shot colour jump or baked-in HUD/text → fix via `localRepair.colorAnchor` / compose grade+grain, and keep all HUD/text in editable overlays or `motion_overlay`.
