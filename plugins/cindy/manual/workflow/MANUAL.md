# OpenBacklot 操作索引

## 作品和版本

- 新建用 `manage_project(action="create")`，只剪现有素材用 `mode="edit"`。查编号用 `manage_project(action="list")`。
- `get_plan(resume=true)` 提供待决定项、在途订单与当前版本，`includeSteps=true` 展开步骤。已有制作单可查 `production_plan(action="status")`。guidance 参数可复用，Agent 自选创作路线。
- `manage_tasks` 查、领、续租、释放网页任务。用当次 leaseToken 和 taskId 交稿。租约过期时核对任务与迟到候选，凭据撤销后需重新连接。
- `get_content(mode="digest"|"slice")` 优先读摘要/片段（续集用上集 `story_state` 与 `assets` 摘要，勿全量拉前集分镜或多份 `guide-*` 手册进主会话）；`get_writing_guide` 取增量规范，旧摘要用 `knownGuideDigest` 复用。创作取舍按本次要求、作品偏好、全局偏好顺序，长期保存用 `manage_project(action="remember_preference")`。
- `save_content` 和 `edit_storyboard` 保存候选，expectedBase 指向读取的基准。写 `episode` 可附 `narrative_state` 同步保存 `story_state`。CONFLICT 时核对当前版本。重放同一写入沿用 operationId。技术错误见 checks.errors，creativeAdvice 与 advisoryOnly 只供参考。警告核验可用 `inspect_stage` 的 warningResolutions 记录本版依据。
- 中间稿只保存。正式送审用 `complete_task(action="submit_for_review",items=[{type,versionId}])`，在对话中给 1–3 句摘要并附控制台链接（`workbench.url`），由用户回复确认或去控制台审阅。人工采纳绑定版本和用户确认。全自动、托管和逐步确认沿用作品授权及制作单审核策略。

## 生成和订单

- `prepare_generation(use="next",episode,shot)` 汇总原单、参考图、镜尾与额度；详查用 `get_media(packet=true)`，模型目录用 `manage_project(action="routing",includeCatalogs=true)`。偏好、选模与外发授权相互独立。
- 已授权用 `autoReserve` 一步预留（仅 `reserved=true` 可提交一次），分步用 `record_generation(action="reserve")`，`handoffPreflight` 列执行端交接文件。
- 异步订单先 `record_generation(action="submitted",generationId,jobId)`；有 `waitCall` 时按 `waitCall.args` 单次调 `wait_result`（勿循环 `poll_result`，超时续查原单），完成后用 `waitCall.attach`+`waitResult`（仅收 `00-收件箱` 文件，留实测 `tokenReceipt`）或 `attach_media(inspect=true,handoffOnly=true)` 交片；同步图附 `jobId`。图片 3–4 张、待审 2–3 镜合批。`ORDER_IN_PROGRESS`/`RESULT_UNKNOWN` 核对原单，未下单可 `release`，确认失败记 `failed`，缺额用 `show_choices`。

## 审片和交付

- `attach_media(inspect=true)` 交片即返初检与盲审 `reviewTemplate`（视频看 `contactSheet.path`，图看 `reviewImage.path`；细查用 `frames=[秒数]` 或 `crop`）。续作见 `next.inspectionFile`；单版盲审 `evidence="blind"`，整片匿名看片 `audience`，委派审片勿再读帧图。路径属 OB 本机，隔离观察须具能力与授权。
- `record_review` 记实见实听证据（听音填 `checks.sound.method="listening"`），未核验标 `unverified`。待补证填 `reviewTemplate`（沿用 `baseReviewId`）或 `evidence=followup` 取缺项；仅补评分/阻断留 `checks={}`（评分 1–5，`machineOverrides` 写足十字依据）。通过且制作单允许时按 `guidance` 推进，遇确认先停。视频可记镜尾与 `highlights`。
- 预览/成片用 `compose_episode`，状态见 `action="status"`；质检/联看用 `qc`/`pair`/`seam`；交互剪辑用 `open_workbench`；纯剪辑见 `workflow/references/edit.md`，单剪音频见同目录 `edit-audio.md`。

`tokenReceipt` 仅记实测用量（`source`、`receiptId`、`totalTokens`），迟到审片回执用 `reviewId` 补录。

## 专题

- 内置技能索引见 `workflow/references/skills.md`（舞蹈见 `dance`）。

- 旁白、配乐、长动效与封面见 `workflow/references/edit-promo.md`。
- 漫剧整集制作单用 `production_plan(action="propose", template="delivery", motionComic=true)`。原画联看、配音测时与本机运镜见 `ghost_manual({ghost_id:"openbacklot",path:"workflow/references/motion-comic.md"})`。
- 视频可逐镜用导演自由模式。自动适配保留镜尾结果，直传用 director.prompt，按 requestKey 预留。登记 jobId 时把真实提交稿及公开参数写入 submission，未知留空。按 generationId 回查见 `ghost_manual({ghost_id:"openbacklot",path:"workflow/references/director.md"})`。
- 新作品单镜试拍用 `save_content(kind="trial")`，输入格式和送审见 `ghost_manual({ghost_id:"openbacklot",path:"workflow/references/trial.md"})`。
- 跨版本救镜、初剪盲看和匿名 A/B 见 `ghost_manual({ghost_id:"openbacklot",path:"workflow/references/finishing.md"})`。看片先记录观感，后对照分镜。试剪仅新增候选。查成片用 compose_episode(action=status)，完整时间轴与质检加 includeDetails=true。
- 数字人主播建档、授权与口型同步用 `ghost_manual({ghost_id:"openbacklot",path:"workflow/references/avatar.md"})`。
- 口播精剪、删停顿、配图、荧光逐词字幕与要点弹卡用 `ghost_manual({ghost_id:"openbacklot",path:"workflow/references/oral.md"})`。
- 代码动效：分镜标 `code_template="motion"` 由制作单免费分派；单镜可用 `attach_media(use="video"|"motion_overlay", webMotion={...})`，`get_media(includeMotionSource=true)` 读源码。纯剪字幕、叠层与蓝图见 `workflow/references/edit.md`。
- 按分镜配乐、试听与换曲用 `ghost_manual({ghost_id:"openbacklot",path:"workflow/references/score.md"})`。
- 分析歌曲与拍 MV用 `ghost_manual({ghost_id:"openbacklot",path:"workflow/references/music-video.md"})`。
- 多平台发行包与发布台账用 `ghost_manual({ghost_id:"openbacklot",path:"workflow/references/publish.md"})`。
