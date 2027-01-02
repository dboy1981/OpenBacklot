---
name: openbacklot-dance
description: Make a virtual character perform the dance in a reference video (舞蹈复刻, 动作迁移, 让角色跳这段舞, 照着跳, motion transfer) in OpenBacklot. Covers checking the dance, the character picture, motion clips, a short paid test, joining overlapping takes without a visible jump, the original music and a side-by-side check. Not for planning a music video from a song.
license: MIT
---

# OpenBacklot Dance Remake (舞蹈复刻)

Dance video + character picture → motion clips → one short test → all takes → one film on the original music → check against the original.

OpenBacklot prepares the clips, finds the seam, joins, adds the music and checks. It does not generate the performance and does not extract a skeleton. The host needs a video model that takes **one character picture and one motion video**. A model that only takes text or first and last frames cannot copy a choreography. If none is available, say so and still deliver the move table, the motion clips and the character picture.

Work in an edit project: `manage_project(action="create", mode="edit")`. The objects below are `cutPlan` values for `compose_episode(action="edit", episode=1)`. Send the current `revision` with each. Times are seconds.

## 1. Check the dance video

1. Import with `{"op":"import","sources":["/abs/ref.mp4"],"libraryOnly":true}`. The original is copied, never changed.
2. `{"op":"scenes","id":REF}` finds cuts, intros and end cards. Keep only the dance. A cut inside the dance starts a new motion clip.
3. `{"op":"contact_sheet","id":REF,"mode":"custom","times":[0,0.5,1,1.5]}` to read the moves. Go finer where they are dense.
4. Write a move table: start–end, arms, legs, facing. Mark turns, high kicks, crossed hands and floor work. Those fail most often.

Best input: one dancer, whole body in frame, one continuous shot. Tell the user early when it is a group dance, cropped at the knees or cut every second.

**Rights and people.** Copying moves gives no rights to the choreography, the music or the dancer's likeness. Remind the user before publishing. The character is an adult or clearly not human, dressed for the stage. Do not make a real person appear to dance from their photo without that person's consent.

## 2. Character picture

Get it approved before paying for video and use the same file for every take.

- Whole body from hair to shoe soles, front view, arms slightly away from the body, nothing in the hands, room above and beside the figure.
- Proportions close to the dancer's. Same aspect as the film. A plain backdrop, or the seam cannot be found automatically.
- Avoid bags, long chains, loose braids and dense small patterns. Skirts need shorts underneath when there are kicks.

## 3. Motion clips

Read the model's allowed lengths first. Cut the dance into clips of exactly an allowed length with **about 1 s of overlap**. A 19.1 s dance on a 10 s model becomes 0–10 and 9.1–19.1. Put the overlap on a clear, upright pose.

For each clip set the timeline to that range of REF at speed 1 with `{"op":"save","plan":{"ratio":"9:16","clips":[{"id":REF,"start":9.1,"end":19.1,"volume":0}]}}`, then `render` with `mode="final"`. Write down where each clip starts in the dance. When black clothes vanish into a dark background, lighten the clip with FFmpeg gamma (1.3–1.8) before using it. The edit has no gamma control.

## 4. Short test, then the rest

1. Pick about 5 s with raised arms, a knee lift and a kick. Tell the user the model, the length, the number of submissions, which files are uploaded, and the price or that it is unknown. **Submit only after they agree, and only as often as they agreed.**
2. Keep the job id. On a timeout query the same job. On failure report the message and stop. Do not resubmit or switch models without asking.
3. Compare with the original (section 6), name the flaws, and ask before the full version.
4. Submit the takes one after another and check each before the next. Import them with `libraryOnly:true`.

In a storyboard project, a dance that fits into one shot can use the normal order instead: attach the motion clip with `attach_media(use="previz_video")` and a legend that says it is a dance to copy. It must be within 1 s of the shot length, and the chosen model must accept a reference video. Long dances belong in an edit project, because shots are trimmed to their storyboard length.

## 5. Join the takes

`offsetSeconds` is the time in the second take minus the time in the first. A second take that starts 9.1 s into the first has **-9.1**.

1. Look: `{"op":"join","id":A,"compareId":B,"offsetSeconds":-9.1}`. `joins` lists up to three cuts, best first. Open `preview`: one row per cut with A, B lined up, and both on top of each other. An outline cannot tell a front from a back or a left hand from a right one, so check that yourself. Prefer a fast movement when scores are close. `window:[9.3,9.8]` limits the search to seconds of A.
2. Join: add `"pick":1`. This makes a new clip that is lined up in size, place and colour at the cut and eases back to its own framing in 2.5 s. It goes to the end of the timeline, so empty the timeline first. `"insert":false` keeps it in the library only. Both takes stay untouched.
3. With a third take, join the new clip with it. The joined clip runs on dance time, so the offset is minus the start of the third clip in the dance.

`reliable:false` comes without `align`, and `warnings` says why: busy backdrop, more than one person, figure cut off, or poses that do not match (check the offset first). `pick` then makes a plain cut. Compare moments with `{"op":"pair","id":A,"compareId":B,"offsetSeconds":-9.1,"times":[9.4]}` before using it. Only one dancer on a plain backdrop is supported. Never dissolve: it shows four arms.

For two versions of one storyboard shot use `inspect_review_media(evidence="seam", mediaId, compareMediaId, offsetSeconds)` and pass the chosen `spliceTakes` unchanged in `attach_media(repairFromMediaId, localRepair)`.

**Music.** Export the original sound once: `manage_project(action="audio_edit", path="/abs/music.wav", options)` with `options={"src":"/abs/ref.mp4"}`. Import it, then mute the dance and lay the music underneath:

```json
{"op":"patch","changes":[{"op":"set","clip":1,"volume":0,"fit":"crop"},{"op":"settings","ratio":"9:16","music":"MUSIC","volume":1,"ducking":"off","musicStart":0}]}
```

`musicStart` is where the dance starts in the reference. `fit:"crop"` avoids hairline bars when a take is not exactly 9:16. Render a preview, then the final. Exports run at 30 fps, so ask the model for 30 fps when it offers a choice.

## 6. Check every take and the film

- `pair` of original and take at each entry of the move table: same arm, same leg, same facing, same moment. Left and right are easily swapped.
- Look at hands crossing the face, kicks, the first and last half second, and all four picture edges.
- `{"op":"seam","id":FILM,"start":8.5,"end":10.5}` exports the seconds around the cut. Still frames cannot prove smoothness, so ask the user to watch the seam and the ending at normal speed.

| Seen | Do |
| --- | --- |
| Figure jumps at the seam | Undo and use the next `pick`, or narrow `window` |
| Limb smeared for 2–3 frames in a kick | Usually reads as motion blur. Tell the user the time |
| Stray shoe or strip beside the figure | Move the seam, or end the film before it |
| Face or outfit changes, wrong leg, missing move | Not repairable locally. Show it and ask before paying again |

Deliver the film, a comparison with the original, the flaws that remain with their times, the real resolution of the takes if the export is larger, and the number of paid submissions.
