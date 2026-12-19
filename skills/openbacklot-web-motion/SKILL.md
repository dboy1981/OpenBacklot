---
name: openbacklot-web-motion
description: Author deterministic 1080p Web/Code Motion clips and transparent overlays in OpenBacklot using built-in templates, custom_html, window.ob motion primitives, audio-reactive profiles, and single-frame preflight checks.
license: MIT
---

# OpenBacklot Web Motion Authoring Skill

Use this skill whenever designing or debugging programmatic motion graphics (`template="custom_html"` or built-in Web Motion templates) in OpenBacklot.

## 1. Choose Built-in Templates Before Writing `custom_html`

Prefer built-in templates when they fit the shot (all 12 built-in templates render deterministically with multi-tab concurrency by default):
- **Titles & Chapters**: `title_card`, `chapter_card`, `kinetic_title`, `countdown`
- **Data & Product**: `metric_counter`, `feature_showcase`, `chat_bubble`
- **Transparent Overlays**: `lower_third_callout` (`placement="overlay"`)
- **Brand Spots**: `brand_intro`, `brand_feature`, `brand_compare`, `brand_outro`

Use `custom_html` only when you need custom layout, SVG/Canvas graphics, audio-reactive visuals, or bespoke multi-beat choreography.

## 2. Deterministic Frame Contract (Mandatory for `custom_html`)

OpenBacklot renders HTML frame-by-frame inside a strictly offline, sandboxed Headless Chrome instance (`default-src 'none'`).

1. **Never drive animation with `requestAnimationFrame`, `setInterval`, `setTimeout`, or CSS `transition`.**
2. **Implement `window.__obRender(t, meta)`** as a pure function of time `t` (seconds):
   - `meta`: `{ duration, fps, width, height, frame, totalFrames, localTime, startSeconds }`
   - Set `window.__obPure = true;` at top-level when your renderer is stateless so OpenBacklot can safely enable multi-tab parallel rendering.
   - Optionally define `window.__obFrameKey(t)` returning a string key for static intervals so unchanged frames are reused without re-encoding.
3. **Never load remote URLs** (CDNs, Google Fonts, external images). Inline all styles, SVGs, and scripts; reference project images only through `window.__obAssets.<key>`.
4. **Use `window.ob.delayRender` for async assets** (e.g., `img.decode()`):
   ```js
   const h = window.ob.delayRender('hero-image');
   const img = new Image();
   img.src = window.__obAssets.primary;
   img.decode().finally(() => window.ob.continueRender(h));
   ```

## 3. Built-in `window.ob` Primitives

Every motion document receives a frozen, zero-dependency `window.ob` SDK:
- `ob.interpolate(v, inputRange, outputRange, { extrapolateLeft: 'clamp', extrapolateRight: 'clamp', easing })`
- `ob.spring({ t, fps, delay, config: { damping, stiffness, mass, overshootClamping }, durationInSec })`
- `ob.segment(t, from, duration)` -> `{ active, localTime, progress }` (scene slicing without global clock math)
- `ob.ease`: `linear`, `easeIn`, `easeOut`, `easeInOut`, `easeBack`, `cubicBezier(x1, y1, x2, y2)`
- `ob.measureText(text, font)` / `ob.fitText(text, { maxWidth, maxFontSize, minFontSize, fontFamily, fontWeight })`
- `ob.audioLevel(t)` / `ob.audioPeak(t)` / `ob.isBeat(t, windowSec)` (when `audioAssetId` is supplied)

## 4. Video Typography & Safe-Area Rules

Design for video, not web pages:
- Set `html, body { width: 100vw; height: 100vh; margin: 0; overflow: hidden; }` and use `unit = Math.min(meta.width, meta.height)` for all typography and spacing.
- Minimum readable sizes at 1080p: main headline `>= 0.065 * unit` (~70px), body/subtitle `>= 0.032 * unit` (~34px), kicker/badge `>= 0.022 * unit` (~24px).
- Keep all text and focal graphics inside an **8–10% safe margin** (`padding: 8%–10%`); reserve the bottom 18–22% on portrait video if captions are enabled.
- Always fit dynamic copy with `ob.fitText(...)` to prevent horizontal overflow.
- For fast camera pans or kinetic entrances, optionally enable `motionBlur: { samples: 3, shutterAngle: 180 }`.

## 5. Fast Verification Workflow (Frame Before Full Render)

1. Call `compose_episode(..., cutPlan: { op: "motion", action: "frame", at: ... })` at ~`15%`, `50%`, and `85%` of duration first.
2. Inspect `diagnostics` before committing to a full video render:
   - `runtimeErrors` -> fix JS exception immediately.
   - `delayedHandles` -> ensure every `ob.delayRender` calls `ob.continueRender` in `finally`.
   - `overflowFrames` -> shrink font via `ob.fitText` or tighten container width.
   - `blockedRequests` -> remove external URLs and inline assets via `window.__obAssets`.
   - `staticWarning` -> confirm `window.__obRender` updates visual styles from `t` (not `rAF`).
3. Only after frames and diagnostics are clean, run `action: "add"` (clip or `placement: "overlay"`).
