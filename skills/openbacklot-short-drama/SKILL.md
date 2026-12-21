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
