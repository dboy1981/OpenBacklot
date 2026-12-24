---
name: openbacklot-ppt
description: Build editable .pptx decks, interactive .html slides, and narrated .mp4 slide videos in OpenBacklot via manage_project(action="ppt") — for both general business/work reporting and OpenBacklot film/short-drama project pitches & storyboards.
---

# OpenBacklot PPT & Presentation Workflow

Use `manage_project(action="ppt")` (powered by the locked OB-Nano zero-dependency PPT engine `packages/media/nano/pptx.js`) to produce:

- **Editable `.pptx`** — native PowerPoint / Keynote / WPS shapes, tables, KPI cards, images and speaker notes.
- **Interactive `.html`** — single-file browser slide deck (arrow keys, presenter notes `N`, fullscreen `F`, print-to-PDF).
- **Narrated `.mp4`** — slide visuals rendered locally + automatic per-slide TTS narration from `notes`.
- **`.pptx` Inspection (`mode: "inspect"`)** — read titles, bullets, tables and speaker notes from an existing `.pptx`.

## 1. General Business & Work Reporting (无需新建影视作品)

Pass `options.deck` (inline JSON) or `options.deckPath` (`deck.json` / existing `.pptx`) directly without `projectId`:

```json
{
  "action": "ppt",
  "path": "/abs/path/report.pptx",
  "options": {
    "deck": {
      "title": "Q4 业务复盘与 Q1 规划",
      "theme": "business",
      "aspect": "16:9",
      "slides": [
        { "layout": "cover", "title": "Q4 业务复盘", "subtitle": "核心指标达成 128%", "notes": "各位好，下面汇报第四季度进展。" },
        { "layout": "metrics", "title": "核心 KPI", "metrics": [{ "label": "收入", "value": "¥1,280万", "delta": "+42%" }, { "label": "留存", "value": "68.5%", "delta": "+6.2pt" }] },
        { "layout": "timeline", "title": "Q1 路线图", "steps": [{ "time": "M1", "title": "上线" }, { "time": "M2", "title": "放量" }] },
        { "layout": "closing", "title": "感谢聆听 · Q&A" }
      ]
    }
  }
}
```

- Change `path` extension to `.html` for interactive web preview, or `.mp4` for narrated video (pass `options.voice` to pick a TTS voice, or `options.narrate: false` for silent timed slides).

## 2. Export OpenBacklot Project Pitch / Storyboard Deck

Pass `projectId` (and optional `episode`) to automatically assemble the project's **outline, character assets (with accepted portraits), and storyboard shots (with accepted frames & dialogue)** into a cinema-themed deck:

```json
{
  "action": "ppt",
  "projectId": "<projectId>",
  "episode": 1,
  "mode": "pptx",
  "options": { "theme": "cinema", "aspect": "16:9", "perShot": false }
}
```

If `path` is omitted, the file is saved under `<projectRoot>/exports/`.

## 3. Themes, Aspects & 11 Layouts

- **Aspects**: `"16:9"` (default), `"4:3"`, `"9:16"`.
- **Themes**: `"business"` (clean light), `"cinema"` (dark + gold), `"editorial"` (warm paper), `"tech"` (midnight slate), or custom `{ base, bg, surface, text, muted, accent, accent2, font, eastAsianFont }`.
- **Layouts**: `cover`, `section`, `bullets` (supports `image` / `callout`), `two_col`, `metrics`, `bars`, `table`, `cards`, `image`, `timeline`, `closing`.

## 4. Quality & Density Rules

- **Conclusion-first titles**: keep titles ≤ 22 Chinese chars, stating the takeaway directly.
- **Keep density clean**: `bullets` 3–5 points; `metrics` 2–4 cards; `table` ≤ 5 cols × 6 rows; `cards` 3/4/6 items; alternate layouts instead of repeating `bullets`.
- **Narration pacing**: write spoken-style `notes` (40–90 Chinese chars/slide) when rendering `.mp4`.
- **Inspect existing `.pptx`**: `manage_project({ action: "ppt", mode: "inspect", path: "/abs/path/slides.pptx" })`.
