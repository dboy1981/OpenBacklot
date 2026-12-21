# OpenBacklot

**Make or edit a short video by describing it in Cindy.** OpenBacklot (OB) keeps the script, storyboard, footage, edit, captions and release files in one local project. Say what you want, let your agent do the work, and approve the versions that matter.

![Video Studio editing The Last Tram, with video, music and caption tracks below the picture](assets/readme/en/studio.webp)

- **No editing software to learn.** Say “cut the pauses and add captions”. Open Video Studio when you want to edit by hand.
- **Start with or without footage.** Begin with an idea, or bring your own videos, photos, song or copy.
- **Change your mind.** You can undo edits, and your source files are never overwritten.
- **Pick up later.** Name the project in a new chat to continue.

## Get started

1. **Install.** Download the `.cindy` file from [GitHub Releases](https://github.com/dboy1981/OpenBacklot/releases/latest), then import and enable it on the Plugins page in Cindy Desktop. Cindy includes Node.js.
2. **Say what you want.** Open a new chat, copy any prompt below and change the details.
3. **Check the result.** Reply with your approval or changes in chat, or open the link from your agent to review it in the web workbench.

## Create a short video

### Start from an idea

> Use OB to start a short drama called The Last Tram. On a rainy night, a conductor finds a ticket dated tomorrow beside the last tram. Write a one-minute suspense episode. Send me the script for review before generating any images or video.

Then work through these steps:

1. **Review the script.** Approve it or ask for a change, such as “Let us hear the ticket punch. Wait until the conductor looks up before we see the date.”
2. **Check the storyboard.** Say “Turn the approved script into a storyboard and show me the pacing first.” Your current agent can write both, with no image or video model set up.
3. **Choose the look.** Confirm the characters and locations before filming starts.
4. **Render the final cut.** Once every shot has an approved video, say “Render the final cut” to get an MP4 and SRT captions.

![Episode one script of The Last Tram awaiting review, with options to approve or return it](assets/readme/en/review.webp)

Choose how involved you want to be:

| Mode | When it asks you |
| --- | --- |
| **Full Auto** | After you confirm permissions and budget, it works through to the final cut without creative check-ins |
| **Co-Director** (recommended) | Once before filming, to confirm the characters and look |
| **Pro Control** | At every draft and every shot |

All three modes stop and ask when they need new permission or run out of budget.

### Make another kind of video

| What you want | Copy this prompt |
| --- | --- |
| **Brand film** | Use OB to turn this copy into a vertical brand film with narration, music and captions. Show me a preview first. |
| **Talking-head video** | Use OB to cut this recording into a short video. Remove retakes and long pauses, and add these pictures when I mention the product. |
| **Music video** | Use OB to find the beats in this song and cut these clips into a music video. Time the cuts to the chorus. |
| **Vlog or montage** | Use OB to turn these videos and photos into a vertical vlog. Suggest an edit first. |
| **Motion comic** | Use OB to make episode one as a motion comic. Show me the artwork and dialogue timing first. |

Attach your files to the chat, or tell your agent where they are on your computer.

## Edit a video

### Describe the change

> Use OB to edit this video. Remove retakes and long pauses, keep the natural rhythm, add captions and show me a preview.

Watch the preview, then keep asking for changes:

| What to change | What to say |
| --- | --- |
| **Pacing** | Make the first two seconds stronger and tighten the rest, but keep the emotional pauses. |
| **One moment** | Cut seconds 3 to 5 and hold that look for another half second. |
| **Captions** | Fix the typo in line 2, move the captions lower and highlight the key words. |
| **Sound** | Add light music and lower it whenever someone speaks. |
| **Picture** | Make the colors warmer, dissolve into clip 2 and slowly push in on the photos. |
| **Format** | Make it vertical without cropping people out. |
| **Two takes** | Use the ticket pickup from take one and the look up from take two. Try joining them before a reshoot. |
| **Undo** | Undo the last change. |

### Edit by hand

1. Tell your agent “Open the OB workbench”, or click **Open local workbench** in the plugin settings.
2. Click **New project** and choose **Free Edit Project**. For speech, choose **Talking Head Studio**.
3. Click **Import** to add videos, photos, audio or SRT captions. Reorder and trim them on the timeline.
4. Click **Preview** to check the edit, then **Export**. Finished videos appear under **Versions** on the right.

**Edit speech like a document.** Open **Transcript**, listen to a line, then tick the ones you don't want. Picture and sound are cut together.

![Listening to lines in the transcript and ticking the ones to cut](assets/readme/en/transcript.webp)

**Keep the choices you repeat.** **Editing preferences** collects habits from your requests and manual changes. A choice that stays the same across three similar projects in a row is applied automatically. You can turn it off or clear it at any time, and your current request always comes first.

**Swap in the original footage.** If you edited a compressed copy, click **Replace with original** on its media card. Once OB confirms both files are the same recording, your cuts, captions and motion stay in place.

## Export and publish

Click **Publish** on a drama's Final cut page or in Video Studio. Choose your platforms to create a video, cover, captions and post text, with checks for length, format and other requirements.

![Release packs for several platforms on the publishing page](assets/readme/en/publish.webp)

- **Global platforms:** TikTok, YouTube, YouTube Shorts, Instagram Reels and X
- **Platforms in China:** Douyin, Xiaohongshu, WeChat Channels, Bilibili and Kuaishou

Upload the files yourself, or let the browser helper fill in the post and click the final publish button yourself. A connected publishing tool can also post for you with your permission.

Final cuts of short dramas are saved in the project's `04-交付/` folder. You can also export FCPXML, OpenTimelineIO or a Jianying draft for other editing software.

## Continue later

> Use OB to pick up episode one of The Last Tram. Check the previous jobs first, then tell me what I need to decide next.

Your agent finds the approved versions and jobs in progress, and checks existing jobs to avoid ordering the same work twice.

## Before you start

- **Local tools:** Editing and export need FFmpeg and ffprobe. Ask your agent to “check OB's local tools”. Motion graphics and designed covers also need Chrome or Chromium.
- **Speech recognition:** Transcript editing and automatic captions use Whisper on your computer. It installs automatically on Apple silicon Macs (macOS 14 or later) and Windows x64 after you confirm the download. You can also import SRT or LRC files.
- **Models and cost:** Choose image, video, voice and review models under **Media tools**. Cloud models may charge you. OB needs your permission before sending scripts, reference images or video to an outside service.
- **Files:** Projects are saved in `~/OpenBacklot/` by default. To back one up, copy the whole folder, including the hidden `.openbacklot` folder.
- **Digital presenters:** Solo talks and two-person exchanges need a separate local engine on an Apple silicon Mac (macOS 15 or later) and each presenter's consent. Personal or research use only. Commercial use is prohibited.

### Speech models and optional engines

View or change the model in the local speech recognition section of **Media tools**. Talking-head edits, transcript editing, drama captions and lyrics share this setting.

- Choose Tiny, Base, Small, Medium, Large-v3-Turbo or Large-v3. OB shows the download size and switches only after the model passes a check. Existing transcripts and corrected lyrics are kept.
- Automatic mode prefers a recommended model you already have. It recommends Base below 8 GB of memory and Small otherwise.
- If you have already set up the environment and weights, you can use MLX Whisper, faster-whisper or WhisperX. faster-whisper falls back to the CPU when CUDA is unavailable. WhisperX needs a local alignment model for each language.
- With a local speaker model, transcripts label each speaker so replies are not mistaken for retakes.

For detailed steps, read the [beginner's guide](https://github.com/dboy1981/OpenBacklot/blob/main/plugins/cindy/GUIDE.md).
