# 纯剪辑项目

本机剪辑、代码动效和宣传片无需剧本或分镜。不自动外发或生成缺失镜头。

单剪音频无需项目，见 `edit-audio.md`。

## 最短操作路径

1. `manage_project(action="create",mode="edit",title="项目名称",prompt="用户剪辑要求")` 创建。续作先用 `get_plan(projectId,includeSteps=false)` 查修订、片长和当前任务。
2. 下列操作都用 `compose_episode(projectId,episode=1,action="edit",revision=当前版本,cutPlan={...})`。episode 固定填 1。读回用 `{op:"read"}`。每次写入后沿用返回的新 revision。冲突时取新状态，不覆盖他人内容。
3. 导入用 `{op:"import",sources:["本机绝对路径", ...]}`。聊天受管素材先用 resolve_local_path 取本机路径。支持常见音视频、图片及 UTF-8 SRT（≤120 条）。按内容去重，默认音画顺排，首份音乐/字幕自动启用；备选素材或旁白 SRT 用 libraryOnly:true 仅入库；图片默认 3 秒；听不到的声音不猜。
4. 未指定剪法用 `{op:"auto",brief:"推荐剪法"}`，按 auto.state 和 guidance 续接。只换画面保留原声用 recut 的 change.kind="picture"。
5. **导出前按需精修**：先读 `{op:"effects_catalog"}` 查转场/运镜/变速/特效/调色，再一次 `{op:"patch",changes:[...]}` 批量配 `transitionIn`、`cameraMotion`/`keyframes`、`speedCurve`、`vfx`、`fit`、`fadeIn`/`fadeOut`、`picture` 与 `settings.grade`。有音乐可用 `{op:"beats"}`/`{op:"beat_sync"}` 卡点，混剪/买量可用 `{op:"direct"}`。详参 `edit-timeline.md`。
6. `{op:"render",waitMs:60000}` 的外层 mode 用 preview/final 导出并直接等完（省轮询）；连续确定性步骤合并为 `{op:"pipeline",steps:[...]}` 一次执行。按输出 file 核对成片，复用同版结果。

## 只取需要的数据

- 查进度用 `{op:"read",brief:true}`。查任务传 `{op:"read",jobId:job.id,waitMs:30000}`（最多 120000），换画改传 previewId。auto 用 `{op:"auto",jobId}`，取消用 `{op:"cancel",id:job.id}`。
- 找编号用 `{op:"read",scope:"assets",kind:"video",query:"机位"}`（count 1–30，offset 翻页）。查动效层用 `{op:"read",scope:"overlays"}`（单层源码加 `id`+`includeHtml:true`）。定位用 `{op:"read",at:2.5,count:3}`。完整时间线用 `{op:"read"}`。
- 已知删段用 `{op:"patch",changes:[{op:"cut",start:2,end:4}]}`，支持 undo/redo。
- 步骤多或收到 DELEGATE_REQUIRED 时，用 `{op:"delegate",brief:"目标与要求"}` 转独立任务，传 id、waitMs:45000 取结果。

## 按当前任务选一章

先看 learning。用顶层 instruction 带用户反馈，见 `edit-learning.md`。

用 `ghost_manual({ghost_id:"openbacklot",path:"workflow/references/edit-picture.md"})` 读对应文件。沿用当前插件身份。

| 要做的事 | workflow/references/ 下的文件 |
| --- | --- |
| 宣传片、整片动效与封面、纯剪配乐、定时旁白、独立人声和交付 | `edit-promo.md` |
| 找相似画面、看代表帧、双机位对齐、保留原声换画、按标注组接 | `edit-picture.md` |
| 试听与定位原声、口误精剪、批改字幕、人物上方双图、转写 | `edit-speech.md` |
| 裁切重排、转场/运镜/曲线变速/视觉特效/调色、多层合成、节拍卡点、AI 导演、字幕与导出 | `edit-timeline.md` |
| 推荐剪法、一句话操作、精剪、调整节奏 | `edit-auto.md` |
| 多版开场、叙事粗剪、声画一起返剪 | `edit-story.md` |
| 质检、对照、溯源、联看、修复、参考片、荧光字幕、代码动效与节奏蓝图 | `edit-quality.md` |
| 配乐贴合片长、绿幕抠像、打发布包、版本回收站、换原片 | `edit-finish.md` |
| 换背景 | `edit-backdrop.md` |
| 歌词识别、校时与卡点动效 | `edit-lyrics.md` |
| 音乐 MV 与买量广告裂变工坊 | `edit-mv-ad.md` |
| 资源库（.cube LUT 滤镜、贴纸花字、光效叠层与特效预设包） | `edit-library.md` |
