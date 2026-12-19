<h1 align="center">
  <img src="apps/workbench/favicon.svg" width="64" height="64" alt=""><br>
  OpenBacklot
</h1>

<p align="center"><strong>Make short films with an AI agent. Direct in chat and edit on your own machine.</strong></p>

<p align="center">
  <a href="README.zh-CN.md">简体中文</a> ·
  <a href="https://github.com/dboy1981/OpenBacklot/releases/latest">Download</a> ·
  <a href="#get-started">Quick start</a> ·
  <a href="#console-tour">Screenshots</a> ·
  <a href="#connect-an-agent">Connect an agent</a> ·
  <a href="#run-from-source">Run from source</a>
</p>

![From script to final cut. The Last Tram in Video Studio, with picture, music and subtitle tracks.](.github/readme/hero-en.webp)

<p align="center">
  <a href="LICENSE"><img src=".github/readme/license.svg" alt="MIT License"></a>
  <a href="#run-from-source"><img src=".github/readme/node.svg" alt="Node.js 22.13+"></a>
  <a href="#connect-an-agent"><img src=".github/readme/mcp.svg" alt="MCP · stdio"></a>
</p>

OpenBacklot is a local workspace for scripts, storyboards, footage and edit history. Start with a story idea or bring your own clips. You choose which takes make the final cut.

## Get started

Choose a client on the computer where you keep your footage. Clients connected to the same local workspace share projects, versions, and review decisions.

| Client | How to get started |
| --- | --- |
| [Cindy Desktop](plugins/cindy/GUIDE.md) | Import the [`.cindy` file](https://github.com/dboy1981/OpenBacklot/releases/latest) under **Plugins** and enable OpenBacklot. Cindy supports review cards and background jobs. |
| [DeepSeek Harness](plugins/deepseek/README.md) | Extract the [plugin ZIP](https://github.com/dboy1981/OpenBacklot/releases/latest) to a permanent folder. Under **Plugins → Add plugin → Install third-party plugin**, select the `dsh-plugin-openbacklot` folder containing `package.json`. Enable it and open a standard chat. |
| Other MCP clients (Claude Code, Codex, Cursor, …) | Install the setup skill with `npx skills add dboy1981/OpenBacklot --skill openbacklot` and ask your agent to set up OpenBacklot, or [connect manually over stdio](#connect-an-agent). |

Try this in chat. Your agent can write the script and storyboard before you set up any image or video models.

> Use OpenBacklot to start a short film called *The Last Tram*. On a rainy night, a conductor finds a ticket dated tomorrow beside the last tram. Write a one-minute suspense story. Stop at the script so I can review it before we generate images or video.

Open the one-time review link on the computer running OpenBacklot, or use the review card in Cindy. Accept the draft or ask for a change, such as “Let us hear the ticket punch first. Wait until the conductor looks up before showing the date.”

<details>
<summary>View a script review in Cindy</summary>

![A script review card for The Last Tram, with the draft and review controls in Chinese.](plugins/cindy/assets/readme/review.webp)

</details>

## Console tour

Follow *The Last Tram* from the project gallery to the edit. The sample project uses different crops of [one concept still](plugins/cindy/assets/readme/last-tram.webp) for its shots. Click any screenshot to enlarge it.

| Choose a project | Review the storyboard |
| --- | --- |
| [![Six projects and two starter stories in the gallery](.github/readme/en/gallery.webp)](.github/readme/en/gallery.webp) | [![Six shots from The Last Tram with framing, duration and approval status](.github/readme/en/storyboard.webp)](.github/readme/en/storyboard.webp) |
| Open a project by its cover or start with the *Last Tram* template. | Compare framing and timing. Which shot should finally reveal the ticket? |

### Try a cut on the timeline

> I like the way she picks up the ticket in take one and looks up in take two. Can we cut those moments together? Keep the original sound and show me a preview.

Your agent checks the marked ranges, hand positions and eyelines across the cut. The preview keeps both originals intact. In Video Studio, adjust the cut, listen for the music cue and check the subtitle timing.

[![The Last Tram in Video Studio with seven clips, a music waveform and a subtitle track](.github/readme/en/studio.webp)](.github/readme/en/studio.webp)

| Edit by transcript | Add an opening title |
| --- | --- |
| [![The transcript panel with sentence selection, timing and audio playback](.github/readme/en/transcript.webp)](.github/readme/en/transcript.webp) | [![An amber opening title with editable text, duration and insertion point](.github/readme/en/motion.webp)](.github/readme/en/motion.webp) |
| Listen to each line. Select a sentence to cut the corresponding picture and sound together. | Pick a template, edit the text and play it back. Insert it at the start or between clips. |

## Work on an episode

Choose **Full Auto** to let the agent work within your permissions and budget, or **Co-Director** to approve the characters and visual style before filming starts. Both require a blind review of the whole film before delivery. The delivery card flags any shots selected after reaching the retry limit. Choose **Pro Control** to approve each draft and take yourself. Work pauses when the agent needs new permissions or more budget.

- **Plan the shots.** Turn the approved script into a storyboard. Preview the timing as an animatic and adjust the reveal before generating footage.
- **Compare takes.** Review frames, mark usable ranges, and try a different cut. Ask the agent to find a moment by what happens in it; a search for “looks back” also finds footage logged as “turns her head” and says which wording matched. A preview can include a take you’re still considering. For the final episode render, each shot needs an approved video that matches the current storyboard.
- **Resume in a new chat.** Ask “Resume episode one of *The Last Tram*. Check pending jobs and show me what needs my approval.” The production sheet tracks accepted versions, jobs and open decisions.
- **Deliver the cut.** Find the first episode’s MP4 and SRT files in `04-交付/E001/` inside the project. For further editing, export FCPXML, OpenTimelineIO (OTIO), or a Jianying draft.

<details>
<summary>See how the production sheet tracks decisions and reshoots</summary>

- **Track the shoot.** The shot strip shows jobs in progress, takes awaiting approval, problems and video orders per shot. Shots without footage use placeholders. Orders with unknown outcomes stay flagged for verification.
- **Estimate the remaining work.** Ask how many shots are reusable, pending review or likely to need another generation. These are counts of video orders. Prices depend on your provider.
- **Check continuity.** For a required action like releasing the ticket, the report identifies the take and time range where the action was seen. It distinguishes shots that show only the result from unreviewed footage. After rendering, it flags missing seconds and suggests where to extend the cut.
- **Trace a change.** Compare revisions and review notes, including any missing reasons. Past fixes show whether a recut or reshoot worked and whether it took another video order. Model history shows counts for comparable shots; anonymized pass counts also accumulate locally across workspace projects by shot risk to guide model routing on new works once enough samples exist. Small samples never trigger an automatic model switch.

These summaries use existing orders and reviews. Turn off project suggestions under creative preferences to hide them.

![The production sheet shows the episode script awaiting review and the steps that depend on it.](plugins/cindy/assets/readme/production.webp)

</details>

### Preview a motion comic

Ask the agent to “Make episode 1 as a motion comic. Preview the artwork and dialogue first, and use local camera moves for inserts.” With an approved script or board, call `production_plan` with the project ID, `action="propose", template="delivery", episode=1, motionComic=true`. The option applies to that plan only.

The plan follows the project's frame settings. If first-frame generation is off, import artwork where needed. Missing pictures appear as slates. Follow the plan to render a preview, then read `motionComic` in `production_plan(action="status")` for numbered contact sheets, similarity and lighting checks, speech timings and shot routes. Dialogue uses the selected recording or an offline scratch voice. Missing audio stays unmeasured. Resolve overruns with a draft revision or a new recording before shooting.

Usable takes are reused. Suitable stills and reaction inserts get local camera motion and return as review candidates. Action, continuity and lip sync retain video generation. Preview and local motion incur no video orders. Existing permissions, budgets and review settings still apply.

## Find your way around the console

**Choose your language.** OpenBacklot follows your browser’s language preferences and supports English, Simplified Chinese, Traditional Chinese, Japanese and Korean. Use the globe in the top bar or the Video Studio sidebar to change it. Save your work first. The page reloads at the same project and episode, and this browser remembers your choice. Scripts, captions, project names and media stay in their original language.

On **Projects**, choose **New project** to start with a story idea or **Import script** to use a script. Star a project to keep it in the sidebar. Open its cover to see the storyboard, or use **…** for production progress and Video Studio. Favorites and the grid or list preference stay in this browser. After you visit episode 1, the gallery can show an approved first frame in place of the built-in artwork.

Switch among script, outline, direction and originals under **Story**. Use the episode number in the top bar to find or add episodes. The storyboard's **…** menu includes batch upload and animatic preview. On **Final cut**, use **Playback version** to select the version for playback, download and approval. Under **Project settings**, you can enable smart sample shot selection (automatically picking the highest-risk independent shot to verify before batch generation), review **Models and sharing permissions**, and inspect or safely clean rebuildable caches, stale staging directories, and unreferenced retired candidates while keeping originals and approved takes protected.

Inside Video Studio, **Projects** opens the project switcher. Collapse either side panel independently, or use **Focus mode** on the monitor to hide both until you exit focus mode.

## Edit existing footage & drama episodes in Video Studio

**Timeline preview.** Studio displays rendered alpha overlays and animated captions at the playhead, including in existing projects. It reads video frames without running project scripts. Smart caption placement uses the current frame until a render of the same revision provides exact positions.

**Build a brand film from copy.** In a free edit, open the specialty tab and choose **Brand film**. Enter the brand and script, optionally select a logo and images, then preview the shot plan. Generate the timeline and preview or export it. **Transcript → Smart captions** highlights key terms and looks for quieter areas of the frame. This uses local Chrome or Chromium and FFmpeg. The [Agent workflow](plugins/cindy/manual/workflow/references/edit-promo.md) needs no custom HTML.

**Add a voice-over to an existing cut.** In a free edit, open **Transcript → Narration** to paste copy or choose an imported SRT. Listen to the A2 voice track on its own or scrub the timeline to hear it with music. Adjust how much the underlying audio dips, then preview or export the mix. The voice follows absolute time. If you shorten the cut, retime the affected lines or disable narration before exporting. Original music and earlier exports remain available.

An Agent can also score a cut to its edit points, render 1080p Web Motion from one HTML source across multiple clips, and extract a PNG at a precise time. [Timed narration, sound and motion commands](plugins/cindy/manual/workflow/references/edit-promo.md) cover imported recordings and optional offline Kokoro setup. Models and Python dependencies are separate from the plugin.

Open the standalone **Video Studio** module (`#/studio`) from the workbench sidebar or home page, or jump straight in from any episode's storyboard or final delivery page (`#/studio/drama/<projectId>/<episode>`). Video Studio is the unified editor for both drama episodes (multi-track cut-plan timeline, single-shot trimming/stage/voice/mask tools, local score, SRT subtitle editing, AI auto-cut, and episode rendering) and standalone edit projects (importing video, images, music, SRT subtitles, or rendering HTML motion cards).

In a standalone edit, choose **Media → Add motion**. Pick a title, chapter, conversation, or countdown, edit the text, and press **Play preview**. Choose a position and press **Add to timeline**, or select **Save to media only** to check the rendered clip first. Built-in templates require no HTML.

Under **Transcript**, use **Listen** to listen to a sentence. Check the lines to remove and press **Cut N lines**. The selection survives searches. Confirm to cut the matching picture and sound together, with a single undo.

In Video Studio, the timeline monitor renders an **export-aligned 5-layer stage** (L1 base clip with live pad/crop/blur framing, L2 picture-in-picture & multi-layer overlays, L3 transparent motion overlays, L4 callout cards, L5 live captions) with a live layer bar so you can **click to select layers, drag/resize PiP and overlays, drag callouts and captions to snap positions, drag crop focus, and double-click callouts or HTML motion titles to edit text in place**. You can also use the non-blocking **floating Point & pin popover** (auto-identifies hit layers or custom boxes, dispatches directly to the connected agent or copies a structured reference, and displays clickable pins on screen), **lock individual clips or the main video track**, **slip-trim**, **retime the whole cut**, **copy/paste selected clip attributes** (`⌘⇧C` / `⌘⇧V`), and run **one-click loudness calibration**.

| What you want to change | What to try |
| --- | --- |
| A reaction comes too late | Replace two seconds of picture with another take while keeping the dialogue, music, and subtitles. |
| Two cameras started at different times | Choose **Sync by audio** to align by shared audio. Drag over a continuous, normal-speed section and preview the other angle with the original sound and subtitles. |
| You have a still or a frame in mind | Ask your agent to find similar frames in other clips by layout and color, without tagging them. Check the actual shot before using it. |
| An interview runs long | Preview pauses measured against room noise. Timed captions, marked reactions and previously replaced picture protect important beats. |
| The opening feels slow | Compare cuts that start with the setting, a question, or a reaction. Preview each opening against the original. |
| You like how another video is cut | Tell the agent to study it as a reference, not to cut it. OB measures where it cuts, holds, and brings sound in, with timecodes, and says what it could not see (no audio track, a cover image only). You can save the extracted pacing as an editable local `Blueprint.md` template and apply it across projects. The reference never enters your material or your exports. |
| Talking-head, edit, or drama shots need crisp UI, text, or overlays | Enable animated word-level captions (`neon_highlight`, `box_pop`, `clean_karaoke`, `minimal_bar`, plus pause-based `paging: "rhythm"` and auto fit-text), corner callout cards, or frame-accurate Web Motion clips and transparent shot overlays (12 schema-driven built-in templates plus offline-sandboxed `custom_html` with multi-tab concurrent rendering, built-in `window.ob` interpolation/spring/segment/fitText/`delayRender` primitives, safe single-frame workbench preview, `audioAssetId` audio-reactive envelopes, optional sub-frame `motionBlur`, multi-image injection, persisted source revisioning, 5-frame check sheets with runtime diagnostics, `skills/openbacklot-web-motion/SKILL.md`, and automatic `code_template="motion"` routing) rendered locally via headless Chrome and FFmpeg. |
| High-energy cuts, Music MVs, or performance UA ads | Use the local Pro Editing Engine (universal transform keyframes & 7 camera motions, 19 transitions, 14 zero-asset VFX, 11 color grades, 24-layer PiP compositor with shape masks & blend modes, 0.25–4x curve speed ramps, and beat/drop auto-sync), open the **Studios** tab for the **Music MV Studio** and **UA Ad Studio**, or manage reusable **Open Asset Library (`ob-asset/v1`)** packs (standard Adobe `.cube` 3D LUTs, parameterized stickers/Lottie/images, black-bg `screen` light overlays, and `fx_preset` stacks designed by your agent, authored locally, or safely imported via HTTPS). [MV & Ad Studio guide](plugins/cindy/manual/workflow/references/edit-mv-ad.md) · [Open Asset Library guide](plugins/cindy/manual/workflow/references/edit-library.md) |
| Lyrics drift out of sync | Import LRC lyrics or align them to the vocal track. Correct individual words and reuse the timing across visual styles. |
| The music starts late or runs out early | Ask the agent to fit the music. OB measures loudness per second and bar lines, suggests an in-point past a near-silent intro, loops on bar lines when the track is short, or skips bars so the song's own ending lands on the last frame. Preview the joins before you export. |
| A clip was shot against a green or blue screen | Ask the agent to check the key first. OB samples five frames, reports screen coverage, uneven lighting and subject colors close to the screen, and renders a before/after image. Then pick another clip, an image, or a flat color as the background. |
| You are ready to post | Ask the agent for a publish bundle of a final export: the video, subtitles for that cut, chapters, a paste-ready description and a cover frame in one folder, checked against a delivery profile. OB does not upload anything. |

Audio matching checks up to 60 seconds for a stable offset within ±15 seconds. If the sound is missing or ambiguous, set the in-point manually. Shot scans use frame timestamps and suppress short flashes. These operations run locally. Music fitting relies on measured loudness and beat estimates, and the key check looks at sampled frames only, so preview the joins and the full keyed clip. [Editing commands and short progress queries](plugins/cindy/manual/workflow/references/edit.md) are grouped by task.

Use the translated shortcuts for quick cuts. The local parser recognizes free-form commands in Chinese. For instructions in other languages, describe the edit to your agent in chat. See the [English guide](plugins/cindy/GUIDE.md) for more examples.

## Run from source

With **Node.js 22.13 or later**, start the workbench from the repository root.

```sh
node bin/openbacklot.js web
```

Open the one-time URL printed in the terminal. The command starts a local service or reuses one that’s already running. Run it again for a fresh link.

### Connect an agent

Connect Claude Code, Codex, Cursor, OpenCode, OpenClaw, Hermes, Antigravity, or any stdio Model Context Protocol (MCP) client to your local OpenBacklot workspace.

#### Install in your agent (recommended)

Install the [setup skill](skills/openbacklot/SKILL.md) with the Skills CLI:

```sh
npx skills add dboy1981/OpenBacklot --skill openbacklot
```

Then ask your agent in chat:

> Install and connect OpenBacklot for me.

Your agent checks Node.js 22.13+, clones this repository into a permanent folder (zero npm dependencies), runs `host setup` for your client, and verifies the environment with `host doctor`. Restart or open a new agent session afterward so the `openbacklot` MCP tools load.

#### Manual setup from source

If you prefer running the commands yourself, clone the repository to a permanent folder (the MCP config points directly to `bin/openbacklot.js`):

```sh
git clone --depth 1 https://github.com/dboy1981/OpenBacklot.git ~/.local/share/openbacklot
cd ~/.local/share/openbacklot
node bin/openbacklot.js host setup claude-code --dry-run
```

Setup issues a local credential and updates the MCP configuration (backing up the existing config to `.bak`). OpenBacklot works without runtime workflow skills—the repository skill above is only an optional installer/onboarding helper. Older skill copies in external clients remain untouched, including any personal edits, and the legacy flags `--skill-dir` and `--no-skill` have no effect.

Use `get_plan(resume=true)` to recover an existing project. Generation receipts identify active orders and applicable preferences. Blind inspections return a checklist and a review template. The agent chooses how to divide the work and handle revisions within the granted permissions.

Apply setup, check the connection, and then restart your agent client:

```sh
node bin/openbacklot.js host setup claude-code
node bin/openbacklot.js host doctor
```

Replace `claude-code` with `codex`, `cursor`, `opencode`, `openclaw`, `hermes`, or `antigravity` for other clients. To revoke access, use the same client name in `node bin/openbacklot.js host revoke claude-code`.

For other stdio clients, run `node bin/openbacklot.js host add my-agent`. The terminal shows the credential once. Save it in the client’s local configuration using the printed instructions.

### MCP Resources, Remixable Templates, Adaptation & Localization

- **MCP Resources & Vertical Skills**: Exposes `openbacklot://skills/*` (`short-drama`, `motion-comic`, `adaptation`, `preflight-audit`, `commercial-ad`) and live read-only snapshots at `openbacklot://project/{projectId}/snapshot`, plus atomic mixed storyboard updates via `edit_storyboard(action="batch")` and a sanitized Host Hub panel in the workbench.
- **Parameterized Remix, `.ob.zip` Share Bundles & 6-Dimension Presets**: Swap cast, scenes, and art style while keeping shot pacing intact; export/import sanitized `.ob.zip` project bundles (stripping tokens, local paths, conversations, and rejected takes with Zip Slip protection); apply 6-dimension creative presets directly to project preferences.
- **1-to-N Reference Adaptation**: SSRF-guarded reference ingestion with same-source `.adaptations/` caching, dramatic causality breakdown, multi-branch adaptation drafts, and one-click compilation into fresh projects without importing reference footage.
- **Lineage Graph, 3-Tier Cost Ledger, Localization & Zero-GPU Blockout**: Zero-dependency SVG asset-to-shot lineage graph with `@` mentions, economy/balanced/flagship episode cost estimates, multi-language SRT & lip-sync dubbing manifests in isolated delivery folders, zero-GPU declarative 3D white-box SVG projections, and a read-only Guide Mode overlay.

## Media tools and project files

- **Rendering** requires FFmpeg and ffprobe. Check for both with `node bin/openbacklot.js host doctor`. If FFmpeg lacks its subtitles filter, OB renders the entire SRT track in a single isolated Chrome or Chromium session and reuses repeated captions. Lyric effects can also use this browser.
- **Transcription** is optional. The built-in Whisper installer supports Apple silicon Macs running macOS 14 or later and Windows x64. You can also import timed subtitles.
- **Cloud generation** can incur charges. Choose your providers and review which scripts, images, and other materials you authorize them to receive.
- **Backups** should include the entire project folder under `~/OpenBacklot/`, including the hidden `.openbacklot/` directory with its version history, jobs, and review records.

## Build and test

With Node.js 22.13+ and `zip`, run `npm run build:deepseek` to create `dist/dsh-plugin-openbacklot-<version>.zip`. The ZIP includes the local service and workbench.

For the full test suite, install FFmpeg and ffprobe and build both plugins. The release tests check both archives.

```sh
npm run build:cindy -- --no-bump
npm run build:deepseek
npm test -- --test-concurrency=2
```

The Cindy build writes `plugins/cindy/openbacklot-<version>.cindy`.

See [CONTRIBUTING.md](CONTRIBUTING.md) for the fork/branch workflow, PR checklist, and review process.

## License

OpenBacklot is available under the [MIT License](LICENSE). Bundled components retain their own notices for [whisper.cpp](packages/media/runtime/whisper-cpp-LICENSE) and [Whisper](packages/media/runtime/whisper-LICENSE). Separately downloaded tools and models have their own terms. The optional avatar engine is for personal or research use only and requires the subject’s consent.
