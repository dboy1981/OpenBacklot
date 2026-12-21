---
name: openbacklot-web-motion
description: Author deterministic 1080p Web/Code Motion clips and transparent overlays in OpenBacklot using built-in templates, custom_html, window.ob motion primitives, audio-reactive profiles, offline Lottie stickers, sampled checks and mobile previews.
license: MIT
---

# OpenBacklot Web Motion Authoring Skill

Use this skill whenever designing or debugging programmatic motion graphics (`template="custom_html"` or built-in Web Motion templates) in OpenBacklot.

## 1. Choose Built-in Templates Before Writing `custom_html`

Prefer built-in templates when they fit the shot (all 13 built-in templates render deterministically with multi-tab concurrency by default):
- **Titles & Chapters**: `title_card`, `chapter_card`, `kinetic_title`, `countdown`
- **Data & Product**: `metric_counter`, `feature_showcase`, `chat_bubble`
- **Presenter stage**: `knowledge_stage`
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

### Use global library overlays on existing footage

Search `get_media(projectId, scope="library", query="清单")` for compact matches with parameter examples. The unfiltered list omits the examples. In Video Studio, pass the following cut plans through `compose_episode(action="edit", projectId, episode=1, revision, cutPlan)`.
- For a read-only sample use `{op:"motion",action:"frame",template:"pack:builtin-step-list",params:{items:["选片","调色","导出"]},at:2.5}`. Use `action:"preflight"` for a sampled review.
- Apply via `{op:"library",action:"apply",id:"builtin-step-list",start:2,duration:6,params:{items:["选片","调色","导出"]}}`. Save `library.applied.overlayId`. With the new revision, `{op:"motion",action:"update",placement:"overlay",id:overlayId,params:{title:"后期流程"}}` preserves the items and position.
- Choose `builtin-shock-word` for emphasis, `builtin-growth-card` for a supplied numeric range, `builtin-step-list` for up to five steps, `builtin-notification` for one message and `builtin-danmaku` for up to six short comments. Replace sample figures and messages with the user's content. The bar shows animation progress.
- Center `builtin-cut-wipe` at the cut by setting start to the cut time minus half the duration. This overlay does not change clip timing.

### Offline Lottie stickers

Use the optional `runtime-lottie-light.obpack.zip` from the OB repository’s resources directory. If missing, point the user to Import asset pack in the workbench library. Keep the player offline and never load a CDN.
- Import self-contained vector JSON with `cutPlan={op:"library",action:"import",kind:"sticker",scope:"project",id:"logo",filePath:"/absolute/path/logo.json"}`. Inspect `library.pack.lottie.warning`. Expressions are ignored. Ask for a vector export without images, external fonts, audio or split assets if needed.
- Preview with `{op:"motion",action:"frame",template:"pack:logo",at:0.5,lottie:{scale:0.3,x:0.75,y:0.25}}`. Change the action to `add` and supply `start` for a transparent layer. Positions are normalized center coordinates. Use `placement:"overlay",id` for subsequent updates. Keep sticker IDs distinct from HTML template IDs.
- Custom layouts can map `lottieAssets:{logo:"pack:logo"}` and call `window.ob.lottie("#mark","logo",{t,loop:true,speed:1,startAt:0})` in the render function. Time is in seconds. The OB clock holds the first frame until startAt, then seeks from the source in-point and loops or holds the final frame. Check `diagnostics.lottieWarnings`.

## 4. Verify the actual frame and timing

Use `compose_episode(action="edit", projectId, episode=1, revision, cutPlan={op:"motion",action:"preflight",clip:1})` for a stored clip. For a new draft supply the template and source instead of a clip number. The offline Chrome check returns `motion.mobilePreview` and `motion.diagnostics` without changing the timeline. Use `action:"frame", at:1.25` for a single local timestamp.

- Check runtime errors, blocked requests, delayed handles and overflow. Compare `appliedFixes` and remaining `craftWarnings`. Use `autoFix:"off"` to inspect the original. Keep imagery and fonts local. Use `ob.fitText` for dynamic copy.
- Report one issue per line with time, location, problem, remedy and what to preserve. Use error, warn and info without a total score. Review timing suggestions with the soundtrack before changing duration. Keep intentional pauses and fades.
- Use `deliveryProfile` for the intended destination. Verify the exported cut with `cutPlan={op:"contact_sheet",mode:"mobile_readability"}` at 360px per tile. Compare with `showSafeArea:false` to see the clean frame. Check legibility on the image, including text baked into Canvas or images.
