# OpenBacklot · Beginner Guide

This guide walks first-time **OpenBacklot** users in Cindy from installing the plugin and configuring models to exporting your first finished short-drama episode.

> For a quick overview, see the [plugin README](README.md). For agent-side protocol details, see the [workflow manual](manual/workflow/MANUAL.md).

---

## Contents

- [1. Three Core Concepts](#1-three-core-concepts)
- [2. Installation & First-Time Setup (3 Minutes)](#2-installation--first-time-setup-3-minutes)
- [3. Three Easy Ways to Start a Project](#3-three-easy-ways-to-start-a-project)
- [4. Choosing a Collaboration Pace](#4-choosing-a-collaboration-pace)
- [5. From First Draft to Final Cut](#5-from-first-draft-to-final-cut)
- [6. Productivity Features Worth Knowing](#6-productivity-features-worth-knowing)
- [7. Troubleshooting & FAQ](#7-troubleshooting--faq)

---

## 1. Three Core Concepts

1. **Direct in chat, review and edit in the workbench**
   - In **Cindy chat**, ask your agent to write outlines, scripts, storyboards, generate media, and inspect takes.
   - In **chat summaries and the web workbench**, the agent gives concise summaries and a one-time workbench link so you can reply in text or open the workbench to read drafts, compare takes, and edit timelines. **Agent submissions stay as candidates until you approve them** (or enable rule-gated auto-advance in a preset).
2. **Everything lives in your local folder**
   - Projects default to `~/OpenBacklot/<Title>` (or any folder you choose).
   - Originals, character sheets, shot media, final cuts (`04-交付/`), and `.openbacklot/` history all stay on your machine.
3. **Lock the writing before spending on media**
   - Writing outlines, scripts, and storyboards requires **no image or video models**—your current Cindy chat agent can start immediately.
   - Generate images and videos only after the storyboard passes local checks.

---

## 2. Installation & First-Time Setup (3 Minutes)

### 2.1 Install and enable the plugin

1. Import the OpenBacklot package (`openbacklot-<version>.cindy`) in Cindy and enable it.
2. The plugin bundles the local service and workbench, so there is no separate server command to run.

### 2.2 Local tools check

Step 1 of the **Kickoff Wizard** automatically checks your local environment:

| Tool | Purpose | Required? |
| --- | --- | --- |
| **FFmpeg / ffprobe** | Frame extraction for review, audio ducking/mixing, lossless subtitle remuxing, and final MP4 rendering | **Recommended** (required for rendering and automated review) |
| **Blender 4.2+** | Static & timed MP4 blockouts (previz) for multi-character blocking and complex camera moves | Optional |
| **macOS `say`** | Local voice synthesis with zero cloud upload | Built into macOS (optional) |

### 2.3 Choose models for images, video, and voice

1. OpenBacklot uses Cindy’s available image and video defaults, local system speech when available and automatic review selection. To change them, open **Agent 与媒体工具** in the workbench or ask your Agent. The writing Agent selector appears when multiple hosts are registered.
2. Pick a model or tool for **image**, **video**, **voice**, and **review**:
   - You can choose a Cindy host model, an Agent MCP (such as `mivo-tool`), local macOS voice (for voice), or manual import.
   - Leaving a step unset falls back to the `mivo-tool` MCP connected in the agent's session when fallback is enabled.
3. **Phone access over Wi-Fi**: Under plugin settings, **Phone LAN workbench access** lets devices on the same LAN open the one-time workbench link shared in chat, or you can toggle it off for `127.0.0.1` loopback only.

> **Privacy note**: Projects are strictly local by default. Before sending scripts or reference images to a cloud model, grant material permissions under project settings (or the kickoff wizard), or confirm a one-time image permission in chat.

---

## 3. Three Easy Ways to Start a Project

### Option A: Send one prompt in Cindy chat (fastest)

Open a chat in Cindy and send:

> Use OpenBacklot to create a short drama called The Last Tram in my default projects folder. On a rainy night, a conductor finds a ticket dated tomorrow beside the last tram. Write a one-minute suspense episode and submit episode 1 for my review.

You will receive a concise summary and a one-time workbench link for episode 1 right in chat.

### Option B: Template Remix or One-Sentence Quick Start

Open the workbench home page (via the workbench link shared in chat, or ask the agent to call `open_workbench`):

- **Templates (`短剧样板`)**: Preview built-in sample dramas (such as *The Last Tram* or *Next Door*), then click **一键 Remix** to adapt the project into your own version.
- **Quick Start (`创建作品`)**: Type a one-line premise and start immediately—OpenBacklot names the project, creates the folder, saves your brief, and applies the `quick_shoot` preset.

### Option C: Import an existing script on the one-screen kickoff page

1. Click **导入剧本** on the workbench home page, or open the kickoff page (`#/p/:id/kickoff`).
2. The page asks for three things only:
   - **① Your story & script**: type a one-line idea or paste/upload a `.txt` / `.md` / `.docx` script (episode count, characters, and scenes are previewed automatically). Existing portraits, scene images, voice samples or videos can be uploaded via **进入批量上传**.
   - **② Model routing, aspect & grants**: inspect effective image, video, voice, and review routes, choose the delivery aspect ratio and asset source, and tick **仅使用本地素材** only if nothing may leave this computer.
   - **③ Collaboration pace**: pick **全自动导演 (Full Auto)**, **联合导演 (Co-Director)**, or **专业制作 (Pro Control)** (see the next section), then start production or prepare text/storyboard first.
3. Fine-grained options (first frames, Blender blockouts, retry limits, audio/subtitles, and review cadence) can be tuned anytime on the project **项目设置** page.

---

## 4. Choosing a Collaboration Pace

The kickoff page, project settings, and chat kickoff card share three presets:

| | Full Auto (`one_click_auto`) | Co-Director (`managed_fast`) | Pro Control (`precision_control`) |
| --- | --- | --- | --- |
| Best for | Short films and trusted workspaces straight to final cut | Longer/multi-episode works or first runs (recommended) | Full control of every step |
| Stops to ask you | **0 mid-flight creative stops**: runs end-to-end through whole-film anonymous audience review and discloses any fallback shots on the delivery card | **1 stop before shooting (Visual Lock)**: drafts automatically, confirms character/scene anchors once before video orders, then runs through whole-film audience review | Every draft and every shot is yours to accept |
| Picture control | Direct shoot + whole-film anonymous audience review | Visual Lock + whole-film anonymous audience review | First frames, blockouts, character sheets and scene views enabled |
| Budget ceiling | 60 generations per episode, 240 per series | Same | Same |

- **Local material only** is a separate switch that works with any preset. Images and videos come from your own files, missing ones pause for your import, nothing is sent to outside services, and earlier outbound grants are withdrawn.
- **You can switch presets or tune individual policies mid-project** at the top of the project **项目设置** page; only unfinished steps are affected.

---

## 5. From First Draft to Final Cut

1. **Review scripts in chat**: Use **采纳并让 Agent 继续** to approve, or **退回修改** with concrete feedback (you can also check **同时记为本作品创作偏好** right inside the rejection form).
2. **Approve the storyboard & cast**: Ask the agent to storyboard the approved episode. Approve character portraits in **设定库** (and turnaround sheets when needed for full-body consistency).
3. **Generate shots or start a plan**: Shoot a test shot first, or open **制作单** and start a shot-by-shot delivery plan. By default it keeps working in the conversation that started it, without opening a new one; if it stops, say “继续” there. Turn on **后台挂机** in the advanced settings only if you want it to run in a separate Cindy task.
   - Compare up to 4 recent versions directly inside media result cards, or inspect side-by-side in the workbench with **38%/62% golden-ratio guides** and **grayscale contrast preview**.
   - Use **Blender shot previews** for multi-character blocking or complex camera moves.
4. **Review, patch, and export**:
   - Use **合成预览** (preview with first frames), **试剪…** (selected shots), or **合成成片** (final MP4 + `.srt` saved to `04-交付/E###/`).
   - Need minor edge trims, digital push-in, or end-color anchoring? Ask the agent to apply local FFmpeg post-repair without burning video retakes.
   - Edit subtitles inline via **编辑字幕…** (lossless remux) or export timelines via **导出剪辑工程** to **Final Cut Pro / DaVinci Resolve (`.fcpxml`)**, **OpenTimelineIO (`.otio`)**, or **Jianying Draft (`.zip`)**.

---

## 6. Productivity Features Worth Knowing

- **Seamless resume**: In any new chat, ask *“Where does this project stand?”* The agent resumes from the checkpoint cursor and reconciles any in-flight jobs.
- **Keep the production plan running**: While a plan runs, the agent shoots, reviews and composes within its quota without asking shot by shot. Use **Pause** when you only want to stop for a while; after a cancel every order needs your confirmation again. A cancelled per-shot or full-episode plan can be **reopened as a draft** (in the workbench, or ask the agent) and continues with its used quota after one confirmation. A retake or model change you ask for by name is attached to the running plan without using its quota. If background auto-run fails, the plan stays running and is marked for takeover: say “continue” and the current chat picks it up; auto-run resumes by itself once the step has moved on.
- **See the models before anything starts**: When external permissions are not yet granted on a new project, the agent lists the image, video and voice models it will use in chat along with a workbench link so you can adjust or confirm. When a production plan starts, it also asks you once to hand the accepted reference files to the generating tool, so background runs no longer stall on that prompt.
- **Pick the model once**: If a project has no specific image or video model, the agent lists the available ones and asks you once before the first order.
- **Cast review before shooting**: In Co-Director (`managed_fast`) mode, before shooting an episode the agent produces missing character and scene images for your confirmation; in Full-Auto (`one_click_auto`), they are blind-reviewed and auto-adopted. In a multi-episode project, an episode can be shot as soon as its storyboard is settled, without waiting for the remaining scripts.
- **Bring your own character and scene images**: Right after the asset library is accepted and before the first image is generated, the agent asks once whose images to use: all AI-generated, all yours, or partly yours. If you provide them, the import wizard opens; files named after a character or scene are matched automatically. You can change the choice later in project settings.
- **Stuck shots and review calibration**: When one shot runs out of attempts, it is parked and the plan keeps shooting the others; the agent lists options in chat (adopt the best existing take, grant one more attempt, revise the storyboard, or leave it for now). Review also learns from your decisions: once you have adopted takes the agent failed for the same kind of issue twice or more, it shows you such takes first instead of paying for a retake, and it pays extra attention to the issues you rejected before.
- **Exact `@` context mentions**: Copy a structured `@openbacklot ... shot=... at=...` tag next to any shot, asset, or player timestamp and paste it into chat.
- **Global Asset Library (`#/library`)**: Save reusable SFX, BGM, voice samples, references, and style packs across projects, or mount read-only local/NAS folders. A fresh install already lists about 60 built-in presets as read-only entries, next to any packs and blueprints you saved globally in Video Studio: looks for suspense, period, romance and city dramas; name strips, episode titles and to-be-continued tags; rain, snow, petals and light leaks; effect packs for twists, fights and flashbacks; and pacing blueprints for a drama episode, product seeding, explainers and vlogs. Each one previews on the page, and you can ask the agent for one in plain words, such as "add a name strip" or "make this shot a flashback". The SFX and BGM tabs also hold 49 built-in sound effects and 8 built-in music tracks, read-only as well: whooshes, beat hits, message alerts, typing, a camera shutter, a heartbeat, thunder, a guzheng sweep, a war drum and more, plus music in suspense, electronic, lo-fi, funk, cinematic, Chinese period, piano ballad and upbeat styles. They are synthesized on your machine the first time you play or use one, so nothing is downloaded. Auto-cut adds effects when the storyboard names a sound, and your own recordings take priority. These are designed sounds, not recordings: realistic sounds such as footsteps, doors or crowds are not included, so save your own. After you approve a character's voice sample or use a local score for an episode, the workbench offers once to save it to the library; nothing is saved until you click. The agent can read what the library holds and reference items for music and sound effects, but cannot add or remove entries.
- **Preferences & supervisor redlines**: Save persistent creative rules and hard project redlines that stay attached to every task and generation call.
- **Editing that learns your habits**: In Video Studio, **Editing preferences** gathers your editing requests, frame notes and the changes you make by hand. A practice that three similar projects in a row agree on is applied automatically. Fill in the **Creator profile** (channel focus, usual platforms, brand styling, usual format) and new projects start from it. Every entry can be stopped, ignored or cleared, and what you ask for this time always wins.
- **Swap in the original footage**: If you cut with compressed transfer copies, click **Replace with original** on a media card in Video Studio and choose the original file. OB checks the sound to confirm it is the same recording, then points every clip at the new file. Cuts, captions and motion stay in place, you can undo, and the next export uses the original quality.
- **Quick palette**: Press **`⌘K`** (`Ctrl+K`) anywhere in the workbench to jump between projects, tabs, and settings.

---

## 7. Troubleshooting & FAQ

- **FFmpeg missing / cannot render**: Install `ffmpeg` and `ffprobe` on your PATH (e.g., `brew install ffmpeg` on macOS) and refresh step 1 of Kickoff.
- **Cloud generation blocked by privacy policy**: Enable the provider under project settings → material permissions, or confirm one-time image permission in chat for a single shot.
- **Cannot open workbench link on phone**: Ensure phone and host share the same Wi-Fi, enable **Phone LAN workbench access** in Cindy plugin settings, and click **Scan on phone** for a fresh QR code (or ask the agent to call `open_workbench`). Signing in once keeps the device signed in for 30 days, and you can sign out all devices anytime in plugin settings.
- **Generation stuck in "unknown" / chat interrupted**: Do **not** resubmit manually—ask the agent to check in-flight jobs or view **制作单**; OpenBacklot reconciles by the original `jobId`.
- **How to back up a project**: Copy the entire project folder **including the hidden `.openbacklot` subfolder** to preserve all versions, tasks, and review history.
