---
name: openbacklot-preflight-audit
description: Pre-flight quality and asset wiring audit in OpenBacklot before spending video generation budget or rendering a final master.
license: MIT
---

# OpenBacklot Pre-Flight Asset & Delivery Audit Skill

Read current-version evidence and order status. Mark missing measurements unverified. Describe the smallest repair and any creative exception. Do not place orders, approve work, or change the project.

## 1. Storyboard & Asset Wiring Check
1. Read `get_plan(projectId)` once. Use `productionAudit` for the active delivery plan. Check the episode, storyboard and asset revision IDs first. Changes are relative to the last in-process inspection. A fresh session starts with the whole board.
2. Follow unresolved entries, changed shots and adjacent seams. Check B07 (cast), A07 (images), B21/B31 (continuity) and P12 (request references) separately. A saved portrait alone does not establish that a particular request used it.
3. If evidence is absent or truncated, use `inspect_stage(kind="storyboard")`, `inspect_stage(kind="prompt")` or `inspect_stage(kind="gate", includeWarnings=true)` for that version. Omit all review and resolution fields. G18–G21 are optional camera, copy, framing and dialogue reminders.
4. Separate script estimates from measured voice timing. Mark missing media, unsupported bindings and unviewed cuts unverified. Give a time and a reason for each suggested change.

## 2. Authorization & Cost Safety Check
1. Confirm routing and workspace/project external-sharing grants from current project status.
2. Reconcile any `pending` or `unknown` generation orders by ID before recommending a retry — never double-spend.
3. Check the cost ledger (`manage_project(action="cost_summary")`) to verify estimated spend aligns with the user's budget tier.

## 3. Final Master QC
- Read the matching delivery evidence by media and render ID. A previous version’s receipt cannot clear this one.
- Before final export, verify every shot has an accepted video matching the current accepted storyboard revision, check loudness/black-frames/silence via `inspect_review_media(evidence="qc")`, and flag missing full-cut review evidence.
