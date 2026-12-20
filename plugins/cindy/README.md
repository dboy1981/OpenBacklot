# OpenBacklot

**Local tools**　Cindy includes Node.js. Projects and writing need no separate Node.js or Python installation. Open Agent and media tools to check FFmpeg and install optional features after confirmation. Offline Whisper supports Apple silicon on macOS 14+ and Windows x64. The personal and research-only presenter engine uses a private Python environment on Apple silicon with macOS 15+. You can also import timed SRT or LRC files.

**Speech recognition**　Under Agent and media tools, select an installed model or confirm a download for Tiny, Base, Small, Medium, Large-v3-Turbo or Large-v3. Verification uses a one-second silent sample and reports the detected backend when available. Changes apply to future speech edits, transcript cuts, episode subtitles and lyrics after a successful check. Existing transcripts and corrected lyrics are preserved. Automatic mode prefers installed Base below 8 GB RAM and Small otherwise.

**Optional engines**　MLX Whisper, faster-whisper and WhisperX require separate local environments and weights. The faster-whisper adapter tries CUDA and falls back to CPU. WhisperX needs a local alignment model for each language. A local diarization pipeline adds anonymous speaker labels to dialogue edits and protects replies from duplicate removal.

**OpenBacklot (OB) is a local, end-to-end AI film and short-drama workspace in Cindy.** Go from a one-line story idea, script, and storyboard to asset review, filming, Video Studio editing, styled multi-platform release packs, publishing, and post-release analytics in one local folder. Already have clips or a finished cut? Import them directly to edit and publish.

**OB handles the repetitive work. Your agent makes creative judgments.** You set the direction and choose what to review.

- **Your agent** writes scenes, plans shots, directs performances, reviews takes, prepares platform-fit captions, and turns analytics into next-episode improvements.
- **OB** organizes media by episode and shot, tracks versions and orders, assembles picture/sound/captions/motion in Video Studio, and builds self-contained multi-platform release packs with styled poster covers and anti-duplicate publish ledgers.

**Editing preferences**　Use the Video Studio toolbar to review suggestions from editing requests, notes, final cuts and your own changes in the workbench. Confirm their scope, ignore them or pause learning. Practices that three similar projects agree on apply automatically until you stop them, and the Creator profile carries your channel, platforms, brand styling and usual format into new projects. Final exports save reusable timing and layout blueprints locally. Source footage, caption text and custom code stay in the project.

## Try this in chat

> Use OB to start a short drama called The Last Tram. On a rainy night, a conductor finds a ticket dated tomorrow beside the last tram. Write a one-minute suspense episode. Send me the script for review before generating any images or video.

Your current agent can write the script and storyboard before you set up media models. If you already have a script, character references, or video, share them and say what to keep.

Open the one-time review link in the OpenBacklot workbench. Click **Approve latest** to continue, or click **Return** with a note like “Let us hear the ticket punch. Wait until the conductor looks up before we see the date.”

![Episode one script of The Last Tram awaiting review in the OpenBacklot workbench](assets/readme/review.webp)

## From first take to final cut

**Check the pacing.** Ask for a storyboard and preview it as an animatic. You can review each draft and take, check in at the storyboard, visual approval, and rough cut, or let the agent proceed within your permissions and budget once you approve the look.

**Try an edit before a reshoot.** Say “Shot 3 has no dialogue. I like the way the conductor picks up the ticket in take one and looks up in take two. Can we cut them together?” OB retrieves both takes and any marked ranges. Your agent checks the hand movement and eyeline. If the cut works, OB saves a separate preview and keeps both originals.

**Resume in a new chat.** Say “Use OB to pick up episode one of The Last Tram.” The production sheet shows approved takes, pending jobs, and versions awaiting review. Your agent checks existing jobs before starting new ones.

![The production sheet shows a script awaiting review and the steps that depend on it](assets/readme/production.webp)

**Export and multi-platform publishing**　A preview can include unapproved takes. Once each shot has an approved video matching the current storyboard, render the final cut. Episode one's MP4 and SRT files go in `04-交付/E001/` inside the project, with exports to FCPXML, OpenTimelineIO, or a Jianying draft. From Final cut, Video Studio, or homepage cards, generate self-contained release packs with styled poster covers (supporting cover regeneration, redo, and safe deletion) and spec preflight for 10 CN and global platforms (Douyin, Xiaohongshu, WeChat Channels, Bilibili, Kuaishou, TikTok, YouTube / Shorts, Instagram Reels, and X), post via local pack, browser draft (stopping before final publish), or external publishing MCP, and promote post-publish analytics lessons into project creative preferences for upcoming episodes.

## Other ways to start

- **Talking-head footage** — “Trim long pauses and false starts. Keep the speaker's natural rhythm, add relevant pictures, and show me a preview.”
- **A song** — “Find the beats and storyboard a music video around the chorus.” OB can also compose a local score for a drama and let you audition it before mixing.
- **Presenter samples** — Create a solo presentation or a two-person exchange with each presenter's consent. This requires a separate local engine on an Apple silicon Mac. Personal or research use only. Commercial use is prohibited.

## Setup and storage

Projects live in `~/OpenBacklot/` by default. Choose tools for images, video, voice, and review in the workbench. Cloud models may incur charges and require permission to send project materials. Ask your agent to check for FFmpeg and ffprobe before extracting frames or rendering locally.

To install, download the `.cindy` file from [GitHub Releases](https://github.com/dboy1981/OpenBacklot/releases/latest), then import and enable it on the Plugins page in Cindy Desktop.
