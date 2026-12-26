---
name: openbacklot-commercial-ad
description: Produce 15-second commercial promos, UGC testimonials, and brand motion spots in OpenBacklot using pain-point hooks, product hero shots, kinetic captions, and local narration/music ducking.
license: MIT
---

# OpenBacklot 15s Commercial & Promo Production Skill

Use this skill for 15–30s product ads, UGC testimonials, and brand launch reels (`specialty="ad"` or `mode="edit"`).

## 1. Optional 15-second example

Keep mood films free of forced sales copy. Use metrics only with verifiable evidence.
- **0–3s Hook**: Pain point question, visual contrast, or instant product close-up with bold kinetic title.
- **3–8s Proof / Demo**: Show tangible mechanism, before/after, or clear usage shot (2–3 tight cuts, 1.5–2.5s each).
- **8–12s Value / Social Proof**: Key metric overlay (`webMotion` kinetic card) + crisp voiceover/presenter beat.
- **12–15s Call-to-Action**: Brand end-slate, clear offer badge, clean audio button.

## 2. OpenBacklot Execution
1. Create project with `manage_project(action="create", specialty="ad", template="ecommerce")` or remix a commercial template.
2. For supplied footage, use `compose_episode` with `promo`, `narration`, `score`, `motion` (1080p code motion overlays), and automatic music ducking.
3. Keep product visuals grounded in real user-supplied product assets; never hallucinate product logos or unverified claims.
4. **Picture-synced sound effects (按画面配音效)**: Lock the rough cut first, spot only key hero reveals, title pops (`callouts` / `motionOverlays`), and product actions (coarse-then-fine frame sampling around impacts), and align to the loudest transient (`hit`/`pop`/`cash` on contact; `whoosh`/`swish` led by ~40%–50% of duration; `riser`/`reverse` leading into the drop). Clip edits (`cut`, `remove`, `insert`, `move`, `copy`, `set`, `set_all`, `retime`) move `sfxCues`, `callouts`, and `motionOverlays` with their owning clips and warn when items are dropped or shortened.
