<h1 align="center">
  <img src="apps/workbench/favicon.svg" width="64" height="64" alt=""><br>
  OpenBacklot
</h1>

<p align="center"><strong>From one-line idea to multi-platform release — local AI film, short drama &amp; video studio.</strong></p>

<p align="center">
  <a href="README.zh-CN.md">简体中文</a> ·
  <a href="https://github.com/dboy1981/OpenBacklot/releases/latest">Download</a> ·
  <a href="#end-to-end-workflow">End-to-end flow</a> ·
  <a href="#get-started">Quick start</a> ·
  <a href="#console-tour">Screenshots</a> ·
  <a href="#multi-platform-publishing-and-feedback-loop">Publish &amp; analytics</a> ·
  <a href="#connect-an-agent">Connect an agent</a> ·
  <a href="#run-from-source">Run from source</a>
</p>

![From script to final cut. The Last Tram in Video Studio, with picture, music and subtitle tracks.](.github/readme/hero-en.webp)

<p align="center">
  <a href="LICENSE"><img src=".github/readme/license.svg" alt="MIT License"></a>
  <a href="#run-from-source"><img src=".github/readme/node.svg" alt="Node.js 22.13+"></a>
  <a href="#connect-an-agent"><img src=".github/readme/mcp.svg" alt="MCP · stdio"></a>
  <a href="https://glama.ai/mcp/servers/dboy1981/OpenBacklot"><img src="https://glama.ai/mcp/servers/dboy1981/OpenBacklot/badges/score.svg" alt="OpenBacklot MCP server on Glama"></a>
  <a href="https://www.tensorblock.co/mcp/servers/github-dboy1981-openbacklot-d8bfb391"><img src="https://mcp-index.tensorblock.co/v1/servers/github-dboy1981-openbacklot-d8bfb391/badge.svg" alt="Indexed on TensorBlock MCP Index"></a>
</p>

OpenBacklot (OB) is a local, open-source production and editing workspace that runs on your own machine. Take a project all the way from **a one-line story idea, script, and storyboard through asset review, filming, Video Studio editing, styled multi-platform release packs, publishing, and post-release analytics** in one local folder. Already have footage or a finished cut? Import clips straight into Video Studio to edit, package, and publish without a script.

## End-to-end workflow

**Your agent makes creative judgments. OB handles the repetitive assembly and state tracking. You keep final sign-off.** Multiple MCP clients connected to the same local workspace share versions, pending orders, and review history so any chat can pick up where you left off.

```mermaid
flowchart LR
  A["1. Develop<br/>Script · Look · Board"] --> B["2. Film & Review<br/>Cast · Takes · Blind QC"]
  B --> C["3. Video Studio<br/>Cut · Captions · Score · Motion"]
  C --> D["4. Pack & Publish<br/>Poster Covers · 10 Platforms"]
  D --> E["5. Review Metrics<br/>Save Lessons · Next Episode"]
  E -. "Auto-applied next ep" .-> A
```

| Stage | What you do | What your agent does | What OB handles locally |
| --- | --- | --- | --- |
| **1. Develop** | Share a one-line premise, import a script, or feed a reference clip for 1-to-N adaptation | Writes the outline, direction, script, and storyboard; sets reveal timing and pacing | Versions every draft and diff; checks runtime, dialogue pacing, and shot numbers; supports animatics and zero-GPU 3D blockout |
| **2. Film & Review** | Pick your level of control (Full Auto / Co-Director / Pro Control) and approve key steps | Locks character look, plans shots, inspects takes, and decides what to keep, recut, or reshoot | Organizes reference stills and previous tail frames, tracks orders and budgets, runs blind QC, and logs continuity evidence |
| **3. Video Studio** | Fine-tune cuts, trim speech pauses, preview motion cards and music, approve the final cut | Splices strong moments across takes, designs motion overlays, and syncs beats | Export-aligned 5-layer timeline, smart obstacle-avoiding captions, local voice/music mix, and exports to MP4/SRT, FCPXML, OTIO, or Jianying draft |
| **4. Pack & Publish** | Generate platform release packs, re-roll covers or redo packs, and confirm before posting | Writes platform-fit titles, captions, and tags; runs browser drafts or external MCP publishing | Builds self-contained packs (optional FFmpeg aspect adaptation without altering the master + offline Chrome poster covers + spec preflight) with anti-duplicate ledgers |
| **5. Feedback Loop** | Record views, completion rate, drop-off seconds, and viewer comments | Reads past lessons and shot pass rates before writing or casting the next episode | Tracks a cross-episode publish matrix and promotes post-release takeaways directly into project creative preferences |

> **You do not have to start from a drama script.** Bring talking-head clips, product footage, a song, or an already-rendered video—start right at **Stage 3 (Video Studio)** or jump straight to **Stage 4 (Pack & Publish)**.

## Get started

Choose a client on the computer where you keep your footage:

| Client | How to get started |
| --- | --- |
| [Cindy Desktop](plugins/cindy/GUIDE.md) | Import the [`.cindy` file](https://github.com/dboy1981/OpenBacklot/releases/latest) under **Plugins** and enable OpenBacklot. Bundled with Node.js and background task dispatch. |
| [DeepSeek Harness](plugins/deepseek/README.md) | Extract the [plugin ZIP](https://github.com/dboy1981/OpenBacklot/releases/latest) to a permanent folder. Under **Plugins → Add plugin → Install third-party plugin**, pick the `dsh-plugin-openbacklot` folder containing `package.json` and enable it. |
| Other MCP clients (Claude Code, Codex, Cursor, Antigravity, …) | Install the setup skill via `npx skills add dboy1981/OpenBacklot --skill openbacklot` and ask your agent to install and connect OB, or [connect manually over stdio](#connect-an-agent). |

Open chat and send this prompt to start your first project. **Writing the script and storyboard only uses your current agent—you can configure image and video models later when you are ready to shoot.**

> Use OpenBacklot to start a short film called *The Last Tram*. On a rainy night, a conductor finds a ticket dated tomorrow beside the last tram. Write a one-minute suspense story. Stop at the script so I can review it before we generate images or video.

Open the one-time review link on the computer running OpenBacklot to accept the draft or return notes such as “Let us hear the ticket punch first. Wait until the conductor looks up before showing the date.”

[![Episode 1 script of The Last Tram awaiting review in the OpenBacklot workbench with Approve latest, View changes, and Return controls](.github/readme/en/review.webp)](.github/readme/en/review.webp)

**Already have a script, character sheets, or filmed clips?** Share them with your agent and state what to keep, or import them in the workbench, map existing clips to shots, and let the agent fill in the remaining shots.

## Console tour

Follow *The Last Tram* along the end-to-end pipeline. The sample project uses different crops of [one concept still](plugins/cindy/assets/readme/last-tram.webp) for its shots. Click any screenshot to enlarge it.

### 1. Pick a project, review the storyboard, and direct at your pace

| Project gallery & templates | Shot-by-shot storyboard |
| --- | --- |
| [![Six projects and two starter stories in the gallery](.github/readme/en/gallery.webp)](.github/readme/en/gallery.webp) | [![Six shots from The Last Tram with framing, duration and approval status](.github/readme/en/storyboard.webp)](.github/readme/en/storyboard.webp) |
| Open a project by its cover, start from *The Last Tram*, or jump straight into Video Studio and Publishing. | Compare framing, timing, and first-frame approvals before spending video credits. |

**Choose how much control you want:**
- **Full Auto**: Runs within your granted permissions and budget with zero mid-run pauses, finishing with a blind review of the whole film (any fallback takes are flagged clearly on delivery).
- **Co-Director**: Pauses once to approve character looks and visual style, then films in batch and runs a blind whole-film review before delivery.
- **Pro Control**: Approve every draft and shot yourself. In every mode, work pauses automatically when new permissions or more budget are required.

**Resume in any new chat:** Ask *“Resume episode one of The Last Tram. Check pending jobs and show me what needs my approval.”* The production sheet restores accepted versions, in-flight orders, and open decisions without duplicating orders.

<details>
<summary>Production sheet, continuity tracking, motion comic preview &amp; craft notes</summary>

- **Track jobs & budgets** — The shot strip shows active jobs, takes awaiting review, issues, and order counts per shot. Orders with unknown outcomes stay flagged for verification instead of retrying blindly. Includes economy / balanced / flagship episode cost estimates.
- **Verify continuity & trace changes** — Search for a moment like “looks back” and OB also matches footage logged as “turns her head” while showing which wording matched. Compare revisions and review notes; anonymized local pass rates also accumulate across workspace projects by shot risk to guide model choice once enough samples exist.
- **Review a cut** — Production plans list changed shots, adjacent seams and unresolved evidence in `preShootChecks.audit`. Use `inspect_stage(kind="gate", includeWarnings=true)` for camera, framing and locked-dialogue reminders. Writing guides, non-blind media reviews and edit QC can offer one optional craft suggestion with alternatives. Disable these with `craftAdvice=false` or pause specific IDs with `craftPaused`. All 27 suggestions await screening. Episode checks use consecutive accepted scripts. Early subtitle reveals require matching word timestamps, and retake comparisons require the same documented failure in two successive takes. Suggestions never edit scripts or start a retake.
- **See where the time and tokens went** — Each shot in a production plan shows how long it waited for media, how long review took and the tokens it used. The plan total adds rendering, handoffs and idle time. Cindy usage is matched to shots by request time; anything without evidence is listed separately instead of being split. Retakes pause once recorded usage reaches 3M tokens for a shot or 25M for an episode; adjust `maxTokensPerShot` and `maxTokensPerEpisode` in the project policy (0 means unlimited). Blender video previz is off by default and can be enabled in project settings.
- **Check a suggestion** — Read `openbacklot://craft/catalog` over MCP, then open the returned `sourcesUri` (e.g. `openbacklot://craft/K09`) for alternatives, tradeoffs and sources. For video adaptations, mark `sourceStart` and `sourceEnd` in seconds on `options.beats` in `adapt_analyze` and `adapt_draft`. Dialogue estimates are compared only when an explicit reference range matches the planned shot length.
- **Compare two cuts** — In the episode’s final tab, open **Compare two cuts**. Choose the original, a variant and one suggestion. Record the change and optionally its cost. OB randomizes playback labels. Confirm an independent viewing after both cuts finish or save a rehearsal. The creator can flag false positives and delete responses locally. Read counts with `compose_episode(action="viewer_cut", projectId, episode, audience={mode:"craft_report"})`. Results never approve footage or change advice status.
- **Long conversations hand work off** — In Cindy, once one turn has made many edits or prepared many shots, OpenBacklot asks the Agent to pass the rest to a separate task with `cutPlan={op:"delegate",brief}`. That task starts without the old conversation, saves to the same project and returns a short summary. Reading, reviewing and delivering finished media are never held back. Set "Long conversations" to warn only in project settings to keep working in the chat.
- **Local edit pipelines & lean receipts** — Video Studio edit calls return compact summaries by default (inline motion-overlay HTML and per-line caption layouts stay on disk until requested with `includeDetails=true` or `read(scope="overlays", includeHtml=true)`). Async edit ops accept `waitMs` up to 120s on launch, and `cutPlan={op:"pipeline", steps:[...]}` runs up to 12 deterministic steps (such as `patch → loudness → render → mix_audit`) locally in one call with automatic revision chaining.
- **Smaller images for review** — Reviewers read one contact sheet per video take and a reduced copy of each still (`reviewImage`, 1024px on the long edge, 1536px for multi-view sheets). Originals stay untouched. To check a face or hand, `inspect_review_media(frames=[seconds])` returns one 720px-wide frame, and `crop` enlarges one area of a still.
- **Check a delivery** — `compose_episode(action="verify", projectId, episode, mediaId)` includes a 360-pixel contact sheet with safe-area guides. New burned captions use the channel layout and report fast cues without retiming dialogue. Inspect the export for actual text fit.
- **Motion comic preview** — Ask your agent to preview an episode as a motion comic (or pass `motionComic=true` in `production_plan`): check numbered contact sheets, lighting hints, and dialogue timings first, then apply local camera moves to suitable inserts without spending video generation credits.
- **Resume a generation job** — With a Mivo connector that supports `wait_result`, OpenBacklot returns the job number and download settings in `waitCall` when an order is registered, so the agent can wait and download in one call, resume after a timeout, and pass the completed receipt to `attach_media` as `waitResult`. Older connectors can still poll and download separately. The episode audit reports the highest cache read for a single turn across the entire project (project totals already include episode turns; missing provider usage receipts remain unknown).
- **Guardrails & prunable plans** — Studio point-and-tell notes link the Agent's summary and optional preview output right back to the note for inline compare, accept, or one-click revert to the pre-note revision (`cutPlan={op:"note", action:"resolve"|"accept"|"revert"}`). Manual storyboard edits can lock fields (`locked_fields`) against Agent overwrites, split/merged shots preserve prior takes via `lineage_shot_ids`, and replaced character portraits or voice samples automatically flag affected shots as stale. Production plans support unchecking individual shots or steps before starting or resuming (`excludedShots` / `excludedSteps`), and short clips can be slowed to meet minimum video-model duration and restored with original audio via `cutPlan={op:"speed_pad", action:"plan"|"pad"|"restore"}`.

![The production sheet shows the episode script awaiting review and the steps that depend on it.](plugins/cindy/assets/readme/production.webp)

</details>

### 2. Unified Video Studio (drama episodes and freeform editing)

**Editing preferences.** Pass the user's editing request in `prompt` on creation and their feedback in `compose_episode.instruction` during edits. Video Studio suggests preferences from local rules, timeline notes, final-cut observations and what you change by hand in the workbench, such as moving captions, picking a pacing variant or undoing an edit. For requests outside the built-in vocabulary, the Agent restates the reusable part as a short rule with `rules` on `learning` feedback. The original wording is not stored. Open **Editing preferences** to confirm for one project or similar projects, disable a rule, pause learning, or clear history for one project or all of them. Confirmed stage size, polish pace and branded caption position fill missing parameters. Explicit settings win, and a request marked as this time only is never learned.

A practice that three similar projects in a row agree on, at least one of them by your own request or change, is applied automatically and marked as such. You can stop it or keep it for good. A confirmed preference pauses once you do otherwise in two projects in a row, until you choose to keep or disable it. The **Creator profile** holds your channel focus, usual platforms, brand styling and format. New projects start from it, together with the aspect ratio, length, caption style and platforms your finished work has in common. Recorded publish metrics rank reusable blueprints and hold back automatic practices whose results are clearly weaker.

Final exports save reusable timing and layout blueprints to the local library, deduplicated by content. Previews, original media, caption text and custom code stay out of shared blueprints. Creation and `get_plan` surface relevant suggestions and recent blueprints. Use **Index current final cut** on an older project. Clearing history keeps confirmed preferences and blueprints. Remove blueprints from the global library separately. [Editing reference](plugins/cindy/manual/workflow/references/edit-learning.md)

> I like the way she picks up the ticket in take one and looks up in take two. Can we cut those moments together? Keep the original sound and show me a preview.

Before reshooting, your agent checks marked ranges, hand positions, and eyelines across takes and saves a separate preview while keeping every original untouched. Open **Video Studio** from any episode or the home page to refine picture, music, voice-over, motion overlays, and captions on an **export-aligned 5-layer stage**.

Search by media name, shot number, or scene in the grid or list on the left; double-click a media card to insert at the playhead or drag it straight onto any timeline slot, music lane, or subtitle lane. Cut quickly with `Q` (ripple trim left), `W` (ripple trim right), `S` / `⌘B` (split), `B` (razor click-to-cut), and `\` (Before/After original compare). The full-height Inspector on the right switches context with the selected clip or track, includes visual caption preset cards, and highlights recent Agent edits on the timeline with one-click per-clip revert or full restore. Drag a panel edge to resize it, or double-click to reset its width.

If you cut with compressed transfer copies, you do not need to edit again. Click **Replace with original** on a media card and choose the original file, or have the Agent call `cutPlan:{op:"relink",id,source}`. OB checks the sound to confirm both files are the same recording and measures any extra lead-in on the original, then points every clip at the new file. Cuts, captions and motion stay in place, the old file remains in the library, and you can undo. If the files do not match, the timeline is left unchanged and OB says why. Export again to get the original quality.

In **Versions**, use the trash icon on a card or **Select multiple** to remove versions after confirmation. Open **Trash** to restore one or more versions. Exported files stay on disk and the source media and timeline remain intact.

**Music MV Studio** keeps the timeline aspect ratio by default. Choose landscape, portrait, or square under **Aspect ratio**. Studio warns about possible cropping or borders before applying a different ratio. Select **Generate MV plans** to see the duration and editing notes for each version. Choose **Batch render MV variants**, then play the videos under **Versions** on the right. Batch rendering leaves your timeline unchanged. By default, only versions too short for the original narration omit it. If every version needs the voice-over, choose **Keep full narration** and adjust the target length to fit.

[![The Last Tram in Video Studio with seven clips, a music waveform and a subtitle track](.github/readme/en/studio.webp)](.github/readme/en/studio.webp)

| Edit by transcript | Add 1080p Web Motion & titles |
| --- | --- |
| [![The transcript panel with sentence selection, timing and audio playback](.github/readme/en/transcript.webp)](.github/readme/en/transcript.webp) | [![An amber opening title with editable text, duration and insertion point](.github/readme/en/motion.webp)](.github/readme/en/motion.webp) |
| Listen line by line, check pauses or false starts to remove, and cut picture and sound together with one undo. | Choose from 12 built-in templates or offline-sandboxed custom HTML, preview, and drop straight onto the timeline. |

Approved episode renders write MP4 and SRT files to `04-交付/E001/` inside the project folder. For finishing in external NLEs, export **FCPXML, OpenTimelineIO (OTIO), or a Jianying draft**.

## Multi-platform publishing and feedback loop

Once your cut is ready, you do not have to manually reframe, redesign covers, or retype captions per site. The episode **Final cut** tab, the **Video Studio** top bar, homepage project cards, and `compose_episode(action="publish")` all drive the same publishing system:

[![Multi-platform Publishing and Release Packs in the OpenBacklot workbench with styled poster covers and Regenerate cover, Redo, and Delete controls](.github/readme/en/publish.webp)](.github/readme/en/publish.webp)

### 1. Self-contained release packs for 10 platforms (CN + Global)

Covers **Douyin, Xiaohongshu (RedNote), WeChat Channels, Bilibili, Kuaishou, TikTok, YouTube Shorts, YouTube, Instagram Reels, and X**. Freeform Video Studio projects can package either exported cuts or imported source clips directly.

Every pack is written to its own folder under `04-交付/发布包/` without modifying the original master:
- **Platform-ready video**: Copies the master losslessly by default, or pass `adapt=true` for local FFmpeg aspect/codec transcoding (`pad` or `crop`).
- **Styled poster covers**: Extracts an aspect-matched frame and renders bold title/badge layouts via offline headless Chrome (`drama_poster`, `editorial`, `bold_hook`, `split_bottom`, `cinematic`, or `raw` frame fallback when Chrome is absent, with `coverPlacement` control for face-safe bottom titles).
- **Subtitles, copy sheet & spec preflight**: Bundles `subtitles.srt`, `COPY.txt`, and `publish.json`, checking duration, aspect ratio, file size, title/body/tag limits, and AI content disclosure fields.
- **Regenerate cover, redo & safe delete**:
  - Click any cover thumbnail or **Regenerate cover…** to pick a random fresh frame, enter an exact timestamp, or switch poster style/headline in place (keeping the same pack ID and linked records);
  - Click **Redo…** to reopen the dialog pre-filled with the pack's settings and optionally replace the old pack (protected automatically if the old pack already has published or in-flight records);
  - Click **Delete** to remove unused packs and their local release directories while protecting any pack tied to active or published records.

### 2. Three decoupled delivery channels (explicit consent, never bypasses logins/CAPTCHAs)

| Channel | Recommended for | How it works & safety boundaries |
| --- | --- | --- |
| **Local pack (`local_pack`)** | All 10 platforms | Copy captions, open the release folder, and jump to the creator studio from the workbench, then record the live URL after posting. |
| **Browser draft (`browser_draft`)** | Xiaohongshu, WeChat Channels, Douyin | Works with the local [OB Publish Companion Chrome/Edge extension](extensions/publish-companion/README.md) (one-click **Fill via Browser Companion** or Agent `bridgeUrl`, streaming video/cover over a 15-minute single-pack `127.0.0.1` ticket directly inside your signed-in browser) or falls back to Agent browser control (`stage_upload` for workspace-scoped Playwright MCP, or drop-then-autofill for inbound-sandboxed browsers). **Always stops before the final Publish button and never bypasses logins or CAPTCHAs.** |
| **External MCP relay (`mcp_relay`)** | Bilibili, Kuaishou, YouTube, TikTok, Instagram, X & scheduled queues | Works with external publishing MCP servers such as AiToEarn. Requires an explicit `capability="publish"` outbound grant plus user confirmation, enforces idempotent `operationId` anti-duplicate locks, supports Douyin two-step QR handoff, and logs timeouts as `unknown` for reconciliation before any retry. |

### 3. Cross-episode matrix and analytics feedback into the next episode

- **Series publish matrix**: Expand the collapsible **Project publish matrix** (or call `publish.mode="matrix"`) to inspect pack, draft, published status, and total views across every episode and platform.
- **Promote lessons into creative preferences**: Click **Analytics…** on any published record to log views, likes, completion rate, drop-off second, viewer feedback, and next-episode lessons—and optionally save the takeaway directly into the project's `creative_preferences` so upcoming episodes inherit it automatically. [Publishing guide](plugins/cindy/manual/workflow/references/publish.md)

## More than short dramas: supported workflows

| Workflow | Example prompt | Highlights |
| --- | --- | --- |
| **AI short drama & motion comic** | “Start *The Last Tram*, draft the script and storyboard, and run Co-Director mode.” | Versioned scripts/boards, character/scene anchors, 3D blockout, 3-tier cost ledger, blind QC, cross-chat resume |
| **Talking-head & podcast cuts** | “Trim false starts and long pauses, keep natural pacing, add b-roll and highlight captions.” | Local Whisper transcription, cut video/audio by checking transcript lines, animated word-level captions & callouts |
| **Brand films & UA ads** | “Build a 15s vertical product promo from this copy with timed narration and smart captions.” | Brand film / UA Ad Studio orchestration, 19 transitions, 14 zero-asset VFX, 24-layer PiP, Open Asset Library (`.cube` LUTs, stickers, presets) |
| **1080p Web Motion & overlays** | “Render a 1080p text-message close-up and layer a transparent call card over shot 3.” | 13 schema-driven templates (including split-screen `knowledge_stage` loupe/compare/checklist) + offline-sandboxed `custom_html`, audio-reactive envelopes, seamless boundary-bridged overlays, background `batch_update`, `contact_sheet` seam checks & `mix_audit` balance diagnostics |
| **Music MVs & synced lyrics** | “Analyze the beats, cut to the wide platform shot on the chorus drop, and add word-synced lyrics.” | Local beat/section detection, word-level lyric styles, clear-beat & split-screen modes, local score auditioning |
| **Reference adaptation & localization** | “Break down this reference clip's structure into two adaptation branches and export EN/JA dub manifests.” | 1-to-N reference adaptation (reference clips never enter your library), parameterized remix, sanitized `.ob.zip` bundles, multi-language SRT & dub manifests |

<details>
<summary>Expand details: Video Studio advanced tools, synced lyrics, presenter engine, console &amp; local ASR</summary>

- **Workbench & 5 UI languages** — Supports English, Simplified Chinese, Traditional Chinese, Japanese, and Korean via the top-bar or Video Studio globe switcher (keeps scripts, captions, and media in their original language). Project settings include smart sample-shot selection, model/outbound permissions, and safe workspace storage cleanup (originals and approved takes stay protected).
- **Brand films, timed narration & smart captions** — Build brand films from copy and images without HTML, layer timed voice-over or SRT narration with automatic music ducking, and place smart captions away from busy regions. [Promo & narration guide](plugins/cindy/manual/workflow/references/edit-promo.md)
- **Speech cleanup** — In an edit project, ask the agent to audition false starts and preview the joins. `listen` returns WAV excerpts, quiet intervals, optional RMS dBFS energy envelopes, and local source alignment; `seam` exports lightweight audio+video previews for arbitrary ranges or multi-range pre-cut splices. `speech_edit` previews cuts plus caption text/timing fixes together, then saves them with timed overlays in one undoable revision (and timing-only overlay shifts/trims reuse rendered `.mov` files without rerendering). Use `knowledge_stage` with `host_compare` or `host_note` to keep the presenter visible. [Examples](plugins/cindy/manual/workflow/references/edit-speech.md)
- **Reference timing** — Studio and adaptation analysis measure hard cuts on videos up to 10 minutes. With `cutTiming: "pts-us"`, seek using the full timestamp in seconds. Review `cutCandidates` separately. They do not affect shot counts or saved blueprints. For an older Studio analysis, use `{op:"reference", path, refresh:true}` to rescan and keep your notes.
- **Pro editing, MV / Ad Studios & Open Asset Library** — Audio-sync multi-cam clips, cut detection and similar-frame search, reusable `Blueprint.md` pacing extraction, bar-aligned music fitting, 5-frame green-screen key diagnostics, 24-layer PiP with shape masks, curve speed ramps, and `ob-asset/v1` asset packs. The Global Asset Library page lists the built-in presets beside the media you saved across projects, along with 49 built-in sound effects and 8 built-in music tracks (including Chinese period, piano ballad and upbeat styles) that are synthesized locally with nothing to download; the agent can read it and reference items for music and sound effects. [Editing guide](plugins/cindy/manual/workflow/references/edit.md) · [MV & Ad Studio guide](plugins/cindy/manual/workflow/references/edit-mv-ad.md) · [Open Asset Library guide](plugins/cindy/manual/workflow/references/edit-library.md)
- **Synced lyrics & split-screen** — Auto-transcribe vocals or import TXT/LRC, fix individual word timings, and export karaoke/pop styles or clean-beat / split-screen lyric reconstructions for clips up to 96 seconds while keeping originals intact.
- **Consent-based presenter engine (personal / research only)** — Solo presenter or two-person Q&A using consented audio/video samples on an Apple silicon Mac (macOS 15+). Commercial use is prohibited. [Presenter guide](plugins/cindy/manual/workflow/references/avatar.md)
- **Local media & ASR tools** — Cindy bundles Node.js; check FFmpeg/ffprobe, install offline Whisper (Apple silicon macOS 14+ / Windows x64, Tiny through Large-v3), or connect separately installed MLX Whisper, faster-whisper, or WhisperX with speaker diarization under **Agent and media tools**.

</details>

### Select sentences, steady a crop and check delivery targets

These options are available through `compose_episode`.

- With `action="oral_cut"`, read `oral={mode:"read",section:"sentences",sourceId:"v1"}`. Reuse the session ID and current revision with `oral={mode:"revise",keepSentences:{sourceId:"v1",ids:[1,3]}}`. IDs follow timed transcript segments within one source. The edit keeps those segments in source order and trims the rest of that source. Review any manual cuts or protected ranges first. Read IDs again after transcript changes.
- With `action="edit"`, set `fit:"crop"` and add `steady:true` to the normalized `fx.follow` box `{x,y,w,h}` for video clips up to 10 seconds. The crop holds while the subject stays in the safe area. Tracking loss or a box too large for the crop stops the render for review.
- After a final render, use `cutPlan={op:"bundle",title:"Demo",delivery:{width:1080,height:1920,fps:30,duration:30,maxMB:20}}`. Optional limits include `maxSeconds`, `lufs` and `maxTruePeakDb`. Read `bundle.check.delivery` and `deliveryChecks` separately from the channel verdict. One MB is one million bytes.

## Run from source

With **Node.js 22.13 or later** (zero third-party npm dependencies), start the workbench from the repository root and open the one-time URL printed in the terminal:

```sh
node bin/openbacklot.js web
```

## Connect an agent

Connect Claude Code, Codex, Cursor, OpenCode, OpenClaw, Hermes, Antigravity, or any stdio Model Context Protocol (MCP) client to your local OpenBacklot workspace.

### Option 1: Install in your agent via Skills CLI (recommended)

Install the repository [setup skill](skills/openbacklot/SKILL.md):

```sh
npx skills add dboy1981/OpenBacklot --skill openbacklot
```

Then ask your agent in chat:

> Install and connect OpenBacklot for me.

Your agent checks Node.js 22.13+, clones this repository into a permanent folder, runs `host setup` for your client, and verifies the setup with `host doctor`. Restart or open a new agent session so the `openbacklot` MCP tools load.

### Option 2: Manual setup from source

Clone the repository into a permanent folder (the MCP config points directly to `bin/openbacklot.js`), preview the change, and apply:

```sh
git clone --depth 1 https://github.com/dboy1981/OpenBacklot.git ~/.local/share/openbacklot
cd ~/.local/share/openbacklot
node bin/openbacklot.js host setup claude-code --dry-run
node bin/openbacklot.js host setup claude-code
node bin/openbacklot.js host doctor
```

Replace `claude-code` with `codex`, `cursor`, `opencode`, `openclaw`, `hermes`, or `antigravity`. Setup backs up your existing config to `.bak` without touching other skills; revoke access with `node bin/openbacklot.js host revoke <client>`. For other stdio MCP clients, run `node bin/openbacklot.js host add my-agent`.

### MCP Resources and extensible workspace

- **Built-in skills and snapshots**. Source and both bundles serve `openbacklot://skills/catalog`. Read `openbacklot://skills/{slug}` on demand for `setup`, `adaptation`, `web-motion`, `publish`, `motion-comic`, `short-drama`, `dance`, `commercial-ad`, `preflight-audit`, `hook-doctor`, `ppt`. Opening and ending advice is read-only. See `openbacklot://project/{projectId}/snapshot` for current project state. Cindy also provides `workflow/references/skills.md`.
- **Dance remake (`dance`)**. Turn a dance video and a character picture into motion clips, then join the generated takes without a visible jump. In an edit project, `cutPlan:{op:"join",id,compareId,offsetSeconds:-9.1}` lists the best cuts between two overlapping takes with a comparison picture. Add `pick:1` to make the joined clip, lined up in size, place and colour. Both takes stay untouched. For two versions of a storyboard shot, use `inspect_review_media` with `evidence:"seam"` and `compareMediaId`, then pass `spliceTakes` to `localRepair`. Works for one dancer on a plain backdrop and reports anything else as unreliable. The agent makes a face close-up from the character picture when you have none, so the face holds up better in turns. For another scene, `{op:"backdrop",id,background}` shows a before/after picture and `apply:true` processes the clip on this computer, keeping the floor shadow and the sound (one person, plain backdrop). The performance itself needs a video model that accepts a motion video.
- **Standalone audio editing**. Call `manage_project` with `action="audio_edit"`, an absolute output `path` (.mp3, .wav, .flac, .m4a or .aac) and `options`. Supply `{"src":"<absolute audio path>","trim":[10,50],"cuts":[[20,25]],"audio":{"denoise":true,"volume":0.9,"fadeIn":0.5,"fadeOut":1}}` to keep 35 seconds. Times refer to the original recording. Use `splice:[{src,start,end}]` to join files or `clips:[{src,trim,speed,audio}]` with `audio.bgm:{src,volume}` and `sfx:[{src,at,volume}]` to mix layers. All input paths must be absolute. Set `options.dryRun=true` to check first. Audio is re-encoded to 48 kHz stereo. Verified exports replace existing output, with input files protected.
- **PPT decks & narrated slide videos (`manage_project(action="ppt")`)**. Powered by the locked zero-dependency OB-Nano PPT engine (`packages/media/nano/pptx.js`). Export native editable `.pptx`, single-file interactive `.html`, or narrated `.mp4` slide videos from general business/work reporting decks (`options.deck` / `options.deckPath`), existing `.pptx` files, or an OpenBacklot project's outline, character portraits and storyboard frames (`projectId` + `episode`).
- **Manage motion**. In Studio, open Motion → Timeline motion. Select “Go to” to preview a clip or overlay, or “Edit” to change its source settings when available. The “Reuse motion clips” section lists each source once. Use + to insert it again. Use “Captions & callouts” for text effects and “Pacing blueprint” for shot order and timing.
- **Global library motion overlays**. Under Motion in Studio, adjust settings or apply a preset directly. The 26 built-in overlays include kinetic text, a metric card, a step list, scrolling comments, a message notification and a transition wipe. Read parameter examples with `get_media(projectId,scope="library",query="step-list")`. In an edit project use `cutPlan={op:"library",action:"apply",id:"builtin-step-list",params:{items:["Shoot","Grade","Export"]}}` and keep `library.applied.overlayId` for in-place edits.
- **Offline Lottie stickers**. In the workbench library, import the [optional player pack](resources/runtime-lottie-light.obpack.zip) ([lottie-web](https://github.com/airbnb/lottie-web) 5.13.0 light, MIT). In Video Studio’s asset library, import a self-contained vector JSON file (up to 3 MiB) and apply it to the timeline. For local files up to 8 MiB use `cutPlan={op:"library",action:"import",kind:"sticker",id:"logo",filePath:"/absolute/path/logo.json"}`, then `{op:"motion",action:"add",template:"pack:logo",start:1,lottie:{scale:0.3,x:0.7,y:0.3}}`. Chrome renders a transparent layer. Expressions are ignored. Convert images, audio, external fonts and segmented files to a standalone vector animation first.
- **Motion preflight**. In an edit project use `compose_episode(action="edit", projectId, episode=1, revision, cutPlan={op:"motion", action:"preflight", clip:1})` on a motion clip. Local Chrome returns a mobile preview and diagnostics without editing the timeline. Render-time layout fixes default to safe mode. Pass `autoFix:"off"` to preserve the original appearance. After export inspect 360px tiles with `cutPlan={op:"contact_sheet",mode:"mobile_readability"}`. Optional settings include `deliveryProfile` and `showSafeArea:false`.
- **Local Asset Packs (`.obpack.zip`)**: Bundle audio/image/video media, sandboxed HTML motion templates (usable via `template: "pack:<id>"` under strict offline CSP), `Blueprint.md` rhythm blueprints, and caption style presets. Import/export via **Media library**, MCP `manage_project(action="asset_packs")`, or `node bin/openbacklot.js pack import|list`.
- **Remixable & shareable projects**: Parameterized cast/scene/style remix, sanitized `.ob.zip` / `.obproj.zip` project packs (stripping tokens, grants, routing, local paths, and rejected takes; import/export from the workbench home gallery or `node bin/openbacklot.js example export|import`), 6-dimension creative presets, zero-dependency SVG asset-to-shot lineage graphs, and read-only Guide Mode.

### Glama MCP Directory

OpenBacklot is listed on the [Glama MCP Directory](https://glama.ai/mcp/servers/dboy1981/OpenBacklot):

- Browse the server's tools and check its quality score on [Glama](https://glama.ai/mcp/servers/dboy1981/OpenBacklot)
- Test MCP servers online using [Glama MCP Inspector](https://glama.ai/mcp/inspector)

## Media tools, storage, and permissions

- **Local-first storage**: Projects live in `~/OpenBacklot/` by default. Back up the entire project folder including its hidden `.openbacklot/` directory to preserve version history, jobs, review records, and publish ledgers.
- **Explicit sharing permissions**: Cloud media models and external publishing services can incur charges and require your explicit approval before scripts, reference stills, or videos leave your machine. Enabling **Local-only mode** blocks all external transfers.
- **Local media tools**: Frame extraction, transcoding, and rendering require FFmpeg and ffprobe (`node bin/openbacklot.js host doctor`). Styled poster covers, Web Motion clips, and animated subtitles render offline via local Chrome or Chromium.

## Build and test

With Node.js 22.13+, `zip`, FFmpeg, and ffprobe installed, build both plugin archives and run the full test suite in order:

```sh
npm run build:cindy -- --no-bump
npm run build:deepseek
npm test -- --test-concurrency=2
```

Artifacts are written to `plugins/cindy/openbacklot-<version>.cindy` and `dist/dsh-plugin-openbacklot-<version>.zip`. See [CONTRIBUTING.md](CONTRIBUTING.md) for the fork/branch workflow and PR checklist.

## License

OpenBacklot is available under the [MIT License](LICENSE). Bundled components retain their own notices for [whisper.cpp](packages/media/runtime/whisper-cpp-LICENSE) and [Whisper](packages/media/runtime/whisper-LICENSE). Separately downloaded tools and models have their own terms. The optional presenter engine is for personal or research use only and requires the subject’s consent.
