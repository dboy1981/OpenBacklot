# OpenBacklot 操作索引

## 作品和版本

- 新建用 `manage_project(action="create")`，只剪现有素材用 `mode="edit"`。查编号用 `manage_project(action="list")`。
- `get_plan(resume=true)` 提供待决定项、在途订单与当前版本，`includeSteps=true` 展开步骤。已有制作单可查 `production_plan(action="status")`。guidance 参数可复用，Agent 自选创作路线。
- `manage_tasks` 查、领、续租、释放网页任务。用当次 leaseToken 和 taskId 交稿。租约过期时核对任务与迟到候选，凭据撤销后需重新连接。
- `get_content(mode="digest"|"slice")` 优先读摘要/片段（续集用上集 `story_state` 与 `assets` 摘要，勿全量拉前集分镜或多份 `guide-*` 手册进主会话）；`get_writing_guide` 取增量规范，旧摘要用 `knownGuideDigest` 复用。创作取舍按本次要求、作品偏好、全局偏好顺序，长期保存用 `manage_project(action="remember_preference")`。
- `save_content` 和 `edit_storyboard` 保存候选，expectedBase 指向读取的基准。写 `episode` 可附 `narrative_state` 同步保存 `story_state`。CONFLICT 时核对当前版本。重放同一写入沿用 operationId。技术错误见 checks.errors，creativeAdvice 与 advisoryOnly 只供参考。警告核验可用 `inspect_stage` 的 warningResolutions 记录本版依据。
- 中间稿只保存。正式送审用 `complete_task(action="submit_for_review",items=[{type,versionId}])`，在对话中给 1–3 句摘要并附控制台链接（`workbench.url`），由用户回复确认或去控制台审阅。人工采纳绑定版本和用户确认。全自动、托管和逐步确认沿用作品授权及制作单审核策略。

## 生成和订单

- `prepare_generation(use="next",episode,shot)` 汇总原单、候选、参考图、镜尾和额度。镜头详情见 `get_media(packet=true)`。模型目录见 `manage_project(action="routing",includeCatalogs=true)`。偏好、模型选择与外发授权相互独立。
- 已授权用 autoReserve 一步预留，仅 reserved=true 可提交一次。分步预留用 `record_generation(action="reserve")`，偏好更新时重新准备。handoffPreflight 列出执行端交接文件。
- 异步订单先 `record_generation(action="submitted",generationId,jobId)`。返回 `waitCall` 且原通道支持时，按 `waitCall.args` 单次调用 `wait_result(...,autoDownload=true)` 等待并下载（勿循环 `poll_result`）；超时沿用同一 jobId 续查，下载失败只重试下载；旧通道沿用查询和下载流程。
- 仅在 completed 且下载成功后，展开 `waitCall.attach` 作为 `attach_media` 参数并传 `waitResult`（保留 jobId、status、downloaded.savedPath 和原单实际返回的 tokenReceipt，只接收本作品 00-收件箱内文件），或按原路径用 `attach_media(inspect=true,handoffOnly=true)` 交片；同步图片交回时附 jobId。图片 3–4 张、待审 2–3 镜合批。ORDER_IN_PROGRESS 或 RESULT_UNKNOWN 时核对原单；未下单可 release，确认失败可记 failed；额度不足用 show_choices。

## 审片和交付

- 用 `attach_media(inspect=true)` 交片，初检和盲审模板在 inspection（视频只读 `contactSheet.path`，图片只读 `reviewImage.path`，另有转写和音频摘要）。细节不清时，视频用 `frames=[秒数]` 补一帧，图片用 `crop`。续作时 `next.inspectionFile` 指向本版初检文件。单版盲审用 `inspect_review_media(evidence="blind")`，隐藏历史结论。主会话委派独立审片时勿再读帧图。文件路径属于运行 OB 的电脑。隔离观察须具备相应宿主能力和授权。整片匿名看片用 audience。
- `record_review` 按 checklist 登记实见、实听的证据。仅抽帧无法核验声音，另行听音时可填 checks.sound.method="listening"。未核验项保留 unverified。待补证时直接填回执中的 reviewTemplate，沿用 baseReviewId；换会话可用 `evidence=followup` 取回缺项。只缺评分或机器阻断依据时保留 `checks={}`。评分为 1–5 分，仅当阻断项确属创作要求时在 machineOverrides 逐项说明至少十字依据。已通过且制作单允许继续时按 guidance 准备下一镜或合成，遇到样片确认等决定先停下。视频可登记实际镜尾和可用片段 highlights。
- 预览或成片用 `compose_episode`，进度和版本见 `action="status"`。质检、对照和接点联看用 qc、pair、seam。交互剪辑与批注用 `open_workbench`。纯剪辑见 `workflow/references/edit.md`。

用量回执 `tokenReceipt` 仅记实测用量（`source`、`receiptId`、`totalTokens`）；子 Agent 交片或审片如可取用量应一并传入，迟到审片回执用 `reviewId` 补录。

## 专题

- 内置技能索引见 `workflow/references/skills.md`。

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
