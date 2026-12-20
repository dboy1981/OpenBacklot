# 纯剪辑项目

本机剪辑、代码动效和宣传片无需剧本或分镜。不自动外发或生成缺失镜头。

## 最短操作路径

1. `manage_project(action="create",mode="edit",title="项目名称",prompt="用户剪辑要求")` 创建。续作先用 `get_plan(projectId,includeSteps=false)` 查修订、片长和当前任务。
2. 下列操作都用 `compose_episode(projectId,episode=1,action="edit",revision=当前版本,cutPlan={...})`。episode 固定填 1，无需创建分集。读回用 `{op:"read"}`。每次写入后沿用返回的新 revision。冲突时取新状态，不覆盖别人刚保存的内容。
3. 导入用 `{op:"import",sources:["本机绝对路径", ...]}`。聊天受管素材先用 resolve_local_path 取本机路径。支持常见音视频、图片及 UTF-8 SRT（≤120 条）。按内容去重，默认音画顺排，首份音乐/字幕自动启用；备选素材或旁白 SRT 用 libraryOnly:true 仅入库；图片默认 3 秒；听不到的声音不猜。
4. 未指定剪法用 `{op:"auto",brief:"推荐剪法"}`，按 auto.state 和 guidance 续接。只换画面保留原声用 recut 的 change.kind="picture"。
5. **导出前按需精修（勿留给用户手工逐段配）**：先读 `{op:"effects_catalog"}` 查转场/运镜/变速/特效/调色，再一次 `{op:"patch",changes:[...]}` 批量配 `transitionIn`、`cameraMotion`/`keyframes`、`speedCurve`、`vfx`、`fit`、`fadeIn`/`fadeOut`、`picture` 与 `settings.grade`。有音乐可用 `{op:"beats"}`/`{op:"beat_sync"}` 卡点，混剪/买量可用 `{op:"direct"}`。详参 `edit-timeline.md`。
6. `{op:"render"}` 的外层 mode 用 preview 试播或 final 导出。按输出 file 在本作品中核对成片。复用同版结果，未完成时查原任务。基本剪辑、取帧、搜相似、测原声均在本机完成。

在 Studio「版本」里可单个或批量移到回收站。用 `{op:"read"}` 查看 `outputs` 与 `trashedOutputs`，核对作品及具体版本后传 `{op:"trash_outputs",ids:[导出编号]}` 或 `{op:"restore_outputs",ids:[导出编号]}`。文件保留，时间线修订号不变。

## 只取需要的数据

- 查进度用 `{op:"read",brief:true}`。已知任务用 `{op:"read",jobId:job.id,waitMs:5000}`，换画试播改传 previewId。waitMs 最多 10000。auto 的任务沿用 `{op:"auto",jobId}`。取消用 `{op:"cancel",id:job.id}`。
- 找编号用 `{op:"read",scope:"assets",kind:"video",query:"机位"}`（count 1–30，offset 翻页）。查动效层轻量清单及空档审计用 `{op:"read",scope:"overlays"}`（单层源码传 `id`+`includeHtml:true`）。定位剪辑用 `{op:"read",at:2.5,count:3}`。完整时间线用 `{op:"read"}`。
- 已知删除区间用 `{op:"patch",changes:[{op:"cut",start:2,end:4}]}`。可用 undo 或 redo。改版后以最新 revision 为准。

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
| 配乐贴合片长、绿幕抠像、打发布包 | `edit-finish.md` |
| 歌词识别、校时与卡点动效 | `edit-lyrics.md` |
| 音乐 MV 专项与买量广告裂变工坊 | `edit-mv-ad.md` |
| 开放资源库（.cube LUT 滤镜、贴纸花字、光效叠层与特效预设包） | `edit-library.md` |
