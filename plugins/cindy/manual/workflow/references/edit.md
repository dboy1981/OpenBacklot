# 纯剪辑项目

剪已有素材或制作本机代码动效、宣传片时用此模式。无需剧本和分镜。按请求使用素材、制作动效、合成配乐与旁白，不自动外发或生成缺失实拍镜头。

## 最短操作路径

1. `manage_project(action="create",mode="edit",title="项目名称")` 创建。续作先用 `get_plan(projectId,includeSteps=false)` 查修订、片长和当前任务。已有本版回执可直接用。
2. 下列操作都用 `compose_episode(projectId,episode=1,action="edit",revision=当前版本,cutPlan={...})`。episode 固定填 1，无需创建分集。读回用 `{op:"read"}`。每次写入后沿用返回的新 revision。冲突时取新状态，不覆盖别人刚保存的内容。
3. 导入用 `{op:"import",sources:["本机绝对路径", ...]}`。聊天收到受管素材先由 Cindy resolve_local_path 取得本机路径。必要时把获准的文件复制到作品目录。支持 MP4、MOV、WebM、PNG、JPEG、WebP、WAV、MP3、M4A、UTF-8 SRT（最多 120 条）。文件按内容去重，默认视频、图片自动顺排，第一份音乐和字幕启用。参考图、录音、备选音乐或旁白 SRT 用 libraryOnly:true 仅入库。可选图片停留时间，默认三秒。听不到的声音不要猜。
4. 未指定剪法用 `{op:"auto",brief:"推荐剪法"}`，按 auto.state 和 guidance 续接。用户已说明意图时可传其原话。只换画面保留原声用 recut 的 change.kind="picture"，见下表。
5. **导出前按需精修画面属性（勿留给用户手工逐段配置）**：先用只读 `{op:"effects_catalog"}` 查看 19 种转场、7 种运镜关键帧、7 种曲线变速、14 种视觉特效与 11 种调色预设，再用一次 `{op:"patch",changes:[...]}` 批量给片段配置 `transitionIn`（第 2 段起）、`cameraMotion`/`keyframes`（静态照片推荐 `ken_burns`/`zoom_in`，UI/文字界面保持克制）、`speedCurve`、`vfx`、`fit`、`fadeIn`/`fadeOut`、`picture` 及 `settings.grade`。有音乐时可用 `{op:"beats"}` / `{op:"beat_sync"}` 自动卡点；混剪/买量/节奏片可直接用 `{op:"direct"}` 一键编排。详情见 `edit-timeline.md`。
6. `{op:"render"}` 的外层 mode 用 preview 试播或 final 导出。按输出 file 在本作品中核对成片。复用同版结果，未完成时查原任务。基本剪辑、取帧、搜相似、测原声均在本机完成。

## 只取需要的数据

- 查进度用 `{op:"read",brief:true}`。已知任务用 `{op:"read",jobId:job.id,waitMs:5000}`，换画试播改传 previewId。waitMs 最多 10000。auto 的任务沿用 `{op:"auto",jobId}`。取消用 `{op:"cancel",id:job.id}`。
- 找编号用 `{op:"read",scope:"assets",kind:"video",query:"机位"}`。类型和文件名均可省略。用 offset=nextOffset 翻页，count 为 1–30。定位剪辑用 `{op:"read",at:2.5,count:3}`。完整时间线用 `{op:"read"}`。
- 已知删除区间用 `{op:"patch",changes:[{op:"cut",start:2,end:4}]}`。可用 undo 或 redo。改版后以最新 revision 为准。

## 按当前任务选一章

用 `ghost_manual({ghost_id:"openbacklot",path:"workflow/references/edit-picture.md"})` 读对应文件。沿用当前插件身份。

| 要做的事 | workflow/references/ 下的文件 |
| --- | --- |
| 宣传片、整片动效与封面、纯剪配乐、定时旁白、独立人声和交付 | `edit-promo.md` |
| 找相似画面、看代表帧、双机位对齐、保留原声换画、按标注组接 | `edit-picture.md` |
| 缩短停顿、按句剪口播、转写、文稿多版试剪 | `edit-speech.md` |
| 裁切重排、转场/运镜/曲线变速/视觉特效/调色、多层合成、节拍卡点、AI 导演、字幕与导出 | `edit-timeline.md` |
| 推荐剪法、一句话操作、精剪、调整节奏 | `edit-auto.md` |
| 多版开场、叙事粗剪、声画一起返剪 | `edit-story.md` |
| 质检、对照、溯源、联看、修复、参考片、荧光字幕、代码动效与节奏蓝图 | `edit-quality.md` |
| 配乐贴合片长、绿幕抠像、打发布包 | `edit-finish.md` |
| 歌词识别、校时与卡点动效 | `edit-lyrics.md` |
| 音乐 MV 专项与买量广告裂变工坊 | `edit-mv-ad.md` |
| 开放资源库（.cube LUT 滤镜、贴纸花字、光效叠层与特效预设包） | `edit-library.md` |
