---
name: openbacklot-preflight-audit
description: Pre-flight quality and asset wiring audit in OpenBacklot before spending video generation budget or rendering a final master.
license: MIT
---

# OpenBacklot Pre-Flight Asset & Delivery Audit Skill

Read current-version evidence and order status. Mark missing measurements unverified. Describe the smallest repair and any creative exception. Do not place orders, approve work, or change the project.

## 1. Storyboard & Asset Wiring Check
1. Read `openbacklot://project/<id>/snapshot` and run `inspect_stage(kind="storyboard")`.
2. Verify every speaking or recurring character in the storyboard exists in accepted `assets` with an accepted portrait/sheet.
3. Verify continuous action cuts reference the upstream shot's `tail_frame` or explicit `continuity_state` anchors.
4. Check dialogue duration vs. shot duration (`timeBudget`) so audio will not clip or overrun the next shot.

## 2. Authorization & Cost Safety Check
1. Confirm routing and workspace/project external-sharing grants from current project status.
2. Reconcile any `pending` or `unknown` generation orders by ID before recommending a retry — never double-spend.
3. Check the cost ledger (`manage_project(action="cost_summary")`) to verify estimated spend aligns with the user's budget tier.

## 3. Final Master QC
- Before final export, verify every shot has an accepted video matching the current accepted storyboard revision, check loudness/black-frames/silence via `inspect_review_media(evidence="qc")`, and flag missing full-cut review evidence.
