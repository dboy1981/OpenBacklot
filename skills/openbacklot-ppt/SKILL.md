---
name: openbacklot-ppt
description: Art-director PPT design system & visual QA workflow in OpenBacklot via manage_project(action="ppt"): anti-slop layout craft, 60-30-10 themes, Bento/Hero Stat decks, mandatory contact-sheet self-review (.jpg/.png), editable .pptx, .html, and narrated .mp4.
---

# OpenBacklot PPT Art-Director & Visual QA Guide

Use `manage_project(action="ppt")` (backed by the locked zero-dependency OB-Nano PPT engine `packages/media/nano/pptx.js`) to turn **one structured deck** (or an OpenBacklot project's outline, character portraits & storyboard frames) into:

- **`.jpg` / `.png` Contact Sheet** (`mode: "preview"` or `.jpg`/`.png` path) — single-image full-deck grid with slide numbers for **mandatory visual self-review** before delivery.
- **`.pptx`** — native editable PowerPoint / Keynote / WPS deck (soft shadows, pill badges, dark/light pacing, borderless-vertical tables, images, speaker notes).
- **`.html`** — portable single-file interactive browser presentation (arrow keys, presenter notes `N`, fullscreen `F`, print-to-PDF).
- **`.mp4`** — narrated presentation video (Chrome slide render + local TTS from `notes`).
- **`.pptx` Inspection** (`mode: "inspect"`) — read titles, bullets, tables & speaker notes from an existing `.pptx`.

---

## 1. Anti-Slop Design System (How to Make Decks Look Designed, Never Generic)

### Rule 1 — Pick ONE Cohesive Visual Direction (60-30-10 Rule)
- `business` (`executive`): Crisp alabaster + royal cobalt + midnight navy hero slides — executive QBR, board, strategy.
- `tech` (`apple_dark`): Pure obsidian + frosted zinc + luminous indigo/cyan — product launch, engineering, AI.
- `editorial` (`editorial_pro`): Warm ivory paper + deep emerald + charcoal contrast — consulting, annual reports.
- `cinema` (`dark` / `pitch`): Theater night black + cinema gold — film/short-drama pitches & storyboards.
- `mint_modern` (`saas`): Crisp white + forest pine + fresh emerald — SaaS, growth, startup decks.
- `terracotta` (`brand`): Soft warm cream + burnt sienna + deep espresso hero — consumer brand, marketing.
- `diary` (`scrapbook` / `pastel` / `work_diary`): **Non-corporate handcraft** — pastel lavender canvas, ultra-rounded cream cards with solid offset shadows, tilted butter-yellow washi tape, mint/blush sticker tags, purple `01/02/03` hairline lists, light airy covers — personal reviews, work diaries, lifestyle, creative/design sharing.
- `matcha_diary` (`cream` / `fresh` / `notebook`): **Non-corporate notebook** — warm oat-cream paper, matcha green + apricot stickers, soft sand offset shadows — education, craft, wellness, team notes.
- `pop_zine` (`zine` / `neo_brutal` / `playful`): **Non-corporate risograph poster** — warm poster paper, crisp `2px` ink borders, hard ink offset shadows, canary/mint/coral stickers — indie zine, anime, gaming, youth campaigns, portfolios.

> For `diary` / `matcha_diary` / `pop_zine`: set deck-level `"eyebrow": "2026 / WORK DIARY"` (quiet top-right label opposite the tilted washi tape) and add `"tag"` on `two_col` cards for tilted pastel stickers + `01 / 02 / 03` hairline lists. Covers & closings stay light and joyful (`lightHero: true`).

### Rule 2 — Choreograph Visual Pacing (Zero Back-to-Back Identical Layouts)
- **Never repeat the same layout twice in a row** (especially never `bullets` → `bullets`).
- **Use dark/light contrast beats**: `cover`, `section`, and `closing` automatically use the dark hero canvas; add `"invert": true` on any key content slide to punctuate the flow.
- **Recommended 8–10 Slide Rhythm**:
  `cover` → `bento` (executive overview) → `hero_stat` (giant focal number + 3 points) → `bars` or `table` → `section` (dark chapter reset) → `two_col` (sharp comparison) → `cards` or `image` (visual proof / cast / storyboard) → `timeline` (3–5 milestones) → `bullets` + `callout` → `closing`.

### Rule 3 — Ruthless Copy Compression (One Takeaway Per Slide, ≥35% Whitespace)
- **Conclusion headlines**: write `"自动化把交付周期缩短 55%"`, not `"背景与分析"`. Keep titles **≤ 18 Chinese chars**.
- **Hard density caps**: `bullets` 3–4 items (rendered as numbered insight strips `01`/`02`/…); `hero_stat` 1 giant value + 2–4 points; `bento` 1 hero card + 2–3 right cards; `metrics` 3–4 KPI cards; `table` ≤ 5 cols × 6 rows; `cards` 3/4/6 items; `timeline` 3–5 steps.

### Rule 4 — Art-Direct Bespoke Images When Visuals Matter
- For general business/brand decks, generate **1–3 cohesive text-free visuals** (via Cindy Art or host image tool) matching the chosen theme color family for `cover` hero art, `bento` hero card, or `image` slides.
- For OpenBacklot film/short-drama projects, pass `projectId` + `episode` directly to pull accepted character portraits and storyboard frames automatically.

---

## 2. Mandatory Visual Self-Review Loop (Never Deliver Blind!)

1. **Draft `deck`** following the Anti-Slop rules above.
2. **Render Contact Sheet & Inspect Every Tile**:
   ```json
   { "action": "ppt", "mode": "preview", "path": "/abs/path/preview.jpg", "options": { "deck": { ... } } }
   ```
   Open `preview.jpg` and check 5 items: no overflow/clipping, balanced whitespace (no huge empty bottom or cramped wall), 2-second focal point clarity, layout/dark-light rhythm, and image harmony.
3. **Iterate & Export Final `.pptx` / `.html` / `.mp4`**:
   Fix weak slides (swap a dull `bullets` slide to `bento` / `hero_stat` / `two_col`, trim text, or add `invert: true`), then export final `.pptx` (or `.html` / `.mp4`).

---

## 3. Quick Call Examples

- **General Business Deck (no `projectId` needed)**:
  ```json
  { "action": "ppt", "path": "/abs/path/q4-review.pptx", "options": { "deck": { "title": "Q4 复盘", "theme": "business", "slides": [ ... ] } } }
  ```
- **OpenBacklot Project Pitch / Storyboard Deck**:
  ```json
  { "action": "ppt", "projectId": "<projectId>", "episode": 1, "mode": "pptx", "options": { "theme": "cinema", "aspect": "16:9" } }
  ```
- **Inspect Existing `.pptx`**:
  ```json
  { "action": "ppt", "mode": "inspect", "path": "/abs/path/slides.pptx" }
  ```
