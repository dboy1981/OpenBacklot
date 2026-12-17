# <img src="apps/workbench/favicon.svg" width="40" height="40" align="middle" alt=""> OpenBacklot

**OpenBacklot is a local workspace for making short films with an AI agent.** Direct the work in chat, compare takes in your browser, and choose what goes into the final cut. Each project folder holds the scripts, storyboards, footage, and edit history.

[简体中文](README.zh-CN.md) · [Latest release](https://github.com/dboy1981/OpenBacklot/releases/latest) · [Install a plugin](#get-started) · [Connect an agent](#connect-an-agent) · [Run from source](#run-from-source)

![The Last Tram concept art. On a rainy night, a conductor finds a ticket beside the tram.](plugins/cindy/assets/readme/last-tram.webp)

> I like how the conductor picks up the ticket in take one and glances up in take two. Can we cut those moments together? Keep the original sound and show me a preview.

OpenBacklot pulls up both takes and the ranges you marked. Your agent checks the conductor’s hands and eyeline across the cut. Watch the preview alongside the originals before deciding whether to reshoot.

## Get started

Choose a client on the computer where you keep your footage. Clients connected to the same local workspace share projects, versions, and review decisions.

- **DeepSeek Harness** — Extract the plugin ZIP to a permanent location. In **Plugins → Add plugin → Install third-party plugin**, select the local `dsh-plugin-openbacklot` folder containing `package.json`. Enable the plugin and open a standard chat. [Find the DeepSeek ZIP on the releases page](https://github.com/dboy1981/OpenBacklot/releases/latest) · [Installation guide](plugins/deepseek/README.md)
- **Cindy Desktop** — Open **Plugins**, import the `.cindy` file directly, and enable OpenBacklot. Cindy provides inline review cards and background task dispatch. [Find the Cindy plugin on the releases page](https://github.com/dboy1981/OpenBacklot/releases/latest) · [Beginner guide](plugins/cindy/GUIDE.md)
- **Other MCP clients** — [Connect your agent](#connect-an-agent) over stdio. You can also [open the browser workbench](#run-from-source) on its own.

Try this in chat. Your agent can write the script and storyboard before you set up any image or video models.

> Use OpenBacklot to start a short film called *The Last Tram*. On a rainy night, a conductor finds a ticket dated tomorrow beside the last tram. Write a one-minute suspense story. Stop at the script so I can review it before we generate images or video.

Open the one-time review link on the computer running OpenBacklot, or use the review card in Cindy. Accept the draft or ask for a change, such as “Let us hear the ticket punch first. Wait until the conductor looks up before showing the date.”

![A script review card for The Last Tram, with the draft and review controls in Chinese.](plugins/cindy/assets/readme/review.webp)

## Work on an episode

Choose **Full Auto** to let the agent work within your permissions and budget, or **Co-Director** to approve the characters and visual style before filming starts. Both require a blind review of the whole film before delivery. The delivery card flags any shots selected after reaching the retry limit. Choose **Pro Control** to approve each draft and take yourself. Work pauses when the agent needs new permissions or more budget.

- **Plan the shots.** Turn the approved script into a storyboard. Preview the timing as an animatic and adjust the reveal before generating footage.
- **Compare takes.** Review frames, mark usable ranges, and try a different cut. Ask the agent to find a moment by what happens in it; a search for “looks back” also finds footage logged as “turns her head” and says which wording matched. A preview can include a take you’re still considering. For the final episode render, each shot needs an approved video that matches the current storyboard.
- **Pick up where you left off.** In a new chat, ask “Resume episode one of *The Last Tram*. Check pending jobs and show me what needs my approval.” The production sheet tracks accepted versions, jobs in progress, and decisions still open. At the top of the sheet, the production floor lays the episode out as a strip of shots: which are generating, which are waiting on you, which have hit trouble, and how many video orders each has used. A shot shows a placeholder until its take is stored, an order with no known result is marked for checking against the original order, and nothing is shown as a percentage. Ask how much is left, and the agent reports which shots can be reused, which have takes waiting for review, and which need a reshoot, as a count of video generations rather than a price. For actions the storyboard or your brief says must be seen, such as a hand letting go of a ticket, the same report points to the take and seconds where review saw it happen, and separates takes that only show the result from footage nobody has reviewed yet. After a cut is rendered, OpenBacklot checks it against the same evidence. If an edit trims away part of a confirmed action, the receipt names the missing seconds of the source and how far to move the out point, so you fix the cut instead of reshooting. The same report answers why a shot is on its current take: which version replaced which, what the review or rejection said at the time, and how two cuts differ. A change nobody explained is listed as unrecorded rather than given an invented reason. When the same kind of problem comes up again, the agent brings what happened last time in this project: how often it was handled, whether by a reshoot or a new cut, whether the result passed review, and whether it cost another video order. It also shows how many takes a model has produced for similar shots and how many passed, as plain counts that never switch models for you when the sample is small. All of this is derived from existing orders and reviews, and turning off suggestions for the project under creative preferences hides it without changing anything else.
- **Deliver the cut.** Find the first episode’s MP4 and SRT files in `04-交付/E001/` inside the project. For further editing, export FCPXML, OpenTimelineIO (OTIO), or a Jianying draft.

<details>
<summary>See the production sheet for The Last Tram</summary>

![The production sheet shows the episode script awaiting review and the steps that depend on it.](plugins/cindy/assets/readme/production.webp)

</details>

### Preview a motion comic

Ask the agent to “Make episode 1 as a motion comic. Preview the artwork and dialogue first, and use local camera moves for inserts.” With an approved script or board, call `production_plan` with the project ID, `action="propose", template="delivery", episode=1, motionComic=true`. The option applies to that plan only.

The plan follows the project's frame settings. If first-frame generation is off, import artwork where needed. Missing pictures appear as slates. Follow the plan to render a preview, then read `motionComic` in `production_plan(action="status")` for numbered contact sheets, similarity and lighting checks, speech timings and shot routes. Dialogue uses the selected recording or an offline scratch voice. Missing audio stays unmeasured. Resolve overruns with a draft revision or a new recording before shooting.

Usable takes are reused. Suitable stills and reaction inserts get local camera motion and return as review candidates. Action, continuity and lip sync retain video generation. Preview and local motion incur no video orders. Existing permissions, budgets and review settings still apply.

## Edit existing footage & drama episodes in Video Studio

Open the standalone **视频 Studio** module (`#/studio`) from the workbench sidebar or home page, or jump straight in from any episode's storyboard or final delivery page (`#/studio/drama/<projectId>/<episode>`). Video Studio is the unified editor for both drama episodes (multi-track cut-plan timeline, single-shot trimming/stage/voice/mask tools, local score, SRT subtitle editing, AI auto-cut, and episode rendering) and standalone edit projects (importing video, images, music, SRT subtitles, or rendering HTML motion cards).

| What you want to change | What to try |
| --- | --- |
| A reaction comes too late | Replace two seconds of picture with another take while keeping the dialogue, music, and subtitles. |
| Two cameras started at different times | Choose **按原声对齐** to align by shared audio. Drag over a continuous, normal-speed section and preview the other angle with the original sound and subtitles. |
| You have a still or a frame in mind | Choose **找相似画面** to search other clips by layout and color, without tagging them. Check the actual shot before using it. |
| An interview runs long | Preview pauses measured against room noise. Timed captions, marked reactions and previously replaced picture protect important beats. |
| The opening feels slow | Compare cuts that start with the setting, a question, or a reaction. Preview each opening against the original. |
| You like how another video is cut | Tell the agent to study it as a reference, not to cut it. OB measures where it cuts, holds, and brings sound in, with timecodes, and says what it could not see (no audio track, a cover image only). You can save the extracted pacing as an editable local `Blueprint.md` template and apply it across projects. The reference never enters your material or your exports. |
| Talking-head or edit clips need punchy packaging | Enable animated word-level captions (`neon_highlight`, `box_pop`, `clean_karaoke`, `minimal_bar`), corner callout cards, or frame-accurate Web Motion clips and transparent overlays (8 built-in templates plus offline-sandboxed `custom_html`) rendered locally via headless Chrome and FFmpeg. |
| Lyrics drift out of sync | Import LRC lyrics or align them to the vocal track. Correct individual words and reuse the timing across visual styles. |
| The music starts late or runs out early | Ask the agent to fit the music. OB measures loudness per second and bar lines, suggests an in-point past a near-silent intro, loops on bar lines when the track is short, or skips bars so the song's own ending lands on the last frame. Preview the joins before you export. |
| A clip was shot against a green or blue screen | Ask the agent to check the key first. OB samples five frames, reports screen coverage, uneven lighting and subject colors close to the screen, and renders a before/after image. Then pick another clip, an image, or a flat color as the background. |
| You are ready to post | Ask the agent for a publish bundle of a final export: the video, subtitles for that cut, chapters, a paste-ready description and a cover frame in one folder, checked against a delivery profile. OB does not upload anything. |

Audio matching checks up to 60 seconds for a stable offset within ±15 seconds. If the sound is missing or ambiguous, set the in-point manually. Shot scans use frame timestamps and suppress short flashes. These operations run locally. Music fitting relies on measured loudness and beat estimates, and the key check looks at sampled frames only, so preview the joins and the full keyed clip. [Editing commands and short progress queries](plugins/cindy/manual/workflow/references/edit.md) are grouped by task.

The workbench currently uses Chinese labels. The [English guide](plugins/cindy/GUIDE.md) walks you through the controls. For editing in English, describe the change to your agent in chat. The workbench’s built-in text shortcuts recognize common Chinese phrases.

## Run from source

With **Node.js 22.13 or later**, start the workbench from the repository root.

```sh
node bin/openbacklot.js web
```

Open the one-time URL printed in the terminal. The command starts a local service or reuses one that’s already running. Run it again for a fresh link.

### Connect an agent

Use the built-in setup tool to connect a client over stdio using the Model Context Protocol (MCP). To preview the configuration for Claude Code, run

```sh
node bin/openbacklot.js host setup claude-code --dry-run
```

Setup issues a local credential and updates the MCP configuration. OpenBacklot works without installed skills. Older copies in external clients remain untouched, including any personal edits. The legacy flags `--skill-dir` and `--no-skill` have no effect.

Use `get_plan(resume=true)` to recover an existing project. Generation receipts identify active orders and applicable preferences. Blind inspections return a checklist and a review template. The agent chooses how to divide the work and handle revisions within the granted permissions.

Run setup and check the connection.

```sh
node bin/openbacklot.js host setup claude-code
node bin/openbacklot.js host doctor
```

Replace `claude-code` with `codex`, `cursor`, `opencode`, `openclaw`, `hermes`, or `antigravity` for other clients. To revoke access, use the same client name in `node bin/openbacklot.js host revoke claude-code`.

For other stdio clients, run `node bin/openbacklot.js host add my-agent`. The terminal shows the credential once. Save it in the client’s local configuration using the printed instructions.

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

## License

OpenBacklot is available under the [MIT License](LICENSE). Bundled components retain their own notices for [whisper.cpp](packages/media/runtime/whisper-cpp-LICENSE) and [Whisper](packages/media/runtime/whisper-LICENSE). Separately downloaded tools and models have their own terms. The optional avatar engine is for personal or research use only and requires the subject’s consent.
