# OpenBacklot 工作流程

只读当前任务所需的章节。以下专题按需打开，沿用当前插件的安装身份。

- 查黑场、静帧、静音、响度或对照两版画面，制作项目用 inspect_review_media 的 evidence=qc 或 pair，按时间窗连看切点用 seam，见 finishing.md。纯剪辑见 edit.md 第 18–24 项。长片批查用 batch_qc，切点联看用 seam，防抖、降噪、人声分离、色彩匹配、主体跟随和遮罩用 repair 试剪。检测只提供证据。
- 只剪用户提供的素材，创建 mode=edit 的纯剪辑项目，读取 `workflow/references/edit.md`。跳过剧本、分镜和生成。只换画面、留原声用 recut 的 change.kind=picture，见 edit.md 开头。旧 brief 会连声一起换。
- 视频可逐镜用导演自由模式。自动适配保留镜尾结果，直传用 director.prompt，按 requestKey 预留。登记 jobId 时把真实提交稿及公开参数写入 submission，未知留空。按 generationId 回查见 `ghost_manual({ghost_id:"openbacklot",path:"workflow/references/director.md"})`。
- 新作品单镜试拍用 `save_content(kind="trial")`，输入格式和送审见 `ghost_manual({ghost_id:"openbacklot",path:"workflow/references/trial.md"})`。
- Cindy 的 `get_plan` 默认简报，续拍加 `resume=true`。同会话自动复用未变的镜头资料和写作指南，订单、授权和待审决定实时读取。缺上下文时用 `includeSteps=true` 展开，指南可用 `mode="full"`。失败镜头的精简包若有 `reusable`，先看片核对标记区间，再考虑局部拼接或补拍。
- 跨版本救镜、初剪盲看和匿名 A/B 见 `ghost_manual({ghost_id:"openbacklot",path:"workflow/references/finishing.md"})`。看片先记录观感，后对照分镜。试剪仅新增候选。查成片用 compose_episode(action=status)，完整时间轴与质检加 includeDetails=true。
- 数字人主播建档、授权与口型同步用 `ghost_manual({ghost_id:"openbacklot",path:"workflow/references/avatar.md"})`。
- 口播精剪、删停顿与配图用 `ghost_manual({ghost_id:"openbacklot",path:"workflow/references/oral.md"})`。
- 智能剪辑、草稿与对白混音用 `ghost_manual({ghost_id:"openbacklot",path:"workflow/references/chat-edit.md"})`。
- 按分镜配乐、试听与换曲用 `ghost_manual({ghost_id:"openbacklot",path:"workflow/references/score.md"})`。
- 分析歌曲与拍 MV用 `ghost_manual({ghost_id:"openbacklot",path:"workflow/references/music-video.md"})`。

## 区分分镜问题与创作建议

- 收到分镜保存、交稿或复检结果后，先查看 `checks.errors` 和 `checks.warnings`。标有 `creativeAdvice` 的合拍、衔接、排镜与估时建议由 Agent 判断，无需改稿或举证。`advisoryOnly` 仅作提示。明确的片长限制、技术错误、项目启用的文字关仍按实际条件检查。带 `resolution` 的警告已有核验依据。其余未决警告按镜头或场景逐条处理。已有订单先查原单，勿重复生成。
- 真问题由 Agent 修订并复检。核对原稿、分镜、参考图和节拍，优先修改有问题的动作、节奏或场次，保留指定片长。舞蹈按连续时间段写清动作、BPM 和拍数。例如 128 BPM 的 32 拍共 15 秒，最后一拍可留给定格。拍点冲突、动作断档、对白超时仍须返修。
- 误报用 `inspect_stage(kind="storyboard", episode, revisionId, warningResolutions=[{warningId,evidence}])` 逐条说明可核对的原文、时间码或动作。沿用当前设定候选的 `assetsRevisionId`。只提供本版未决编号，不能批量填“无影响”。本次检查会返回最新结果，仍有未处理项就继续修复。改版后重新核验，旧证据不能跨版生效。
- 只有同一问题实质修订两次仍无法解决，或改动会影响原意时，才用 `allowWarnings=true` 展示差异、影响和可选方案请用户决定。警告核验不代替审批，也不能豁免阻断错误、购买生成额度或改变既有订单。

## 拍摄和返修

- 拍之前读原剧本与上一镜实际镜尾，先定观众必须看见的动作结果。G16 提醒核对取景，G17 提醒核对多人关系变化的时长。两者均为建议。能连贯演完就保留自然表演，必须分开才看得清的动作可分别取景。
- 对照最终发送的文字与参考图顺序，核对原句、说话人和关键动作。精简镜头包的 `facts` 汇总状态、可用额度和审片出处。`acceptedRefs` 是采纳版，`passedRefs` 是当前计划允许使用的审片通过候选，重名项见 `facts.ambiguousRefs`。按原编号查在途单。返修视频时以 `repairMediaId` 指明来源，可用 `repairFocus` 写 1–260 字调整重点，分步预留沿用相同参数。原审片意见留在 `request.repair.feedback`。
- 检查结果出现 requiredAestheticScores 时，按列出的六项给出 1 到 5 分的 aestheticScores。已有完整的五项审片证据、仅缺美学分时，用 record_review 带 mediaId、最新待补的 baseReviewId、checks={} 和缺项评分。无法核验时保留待补状态。

作品保存在本机目录；全自动（`one_click_auto`，短片默认）获授权后文字、定妆与镜头经规则/盲审自动采纳，整片盲看后直出成片卡；非全自动下交付为待审候选；用户上传与 `外部编辑/` 直接生效。

## 核心原则

- **审核节奏**　`one_click_auto`（全自动导演）获授权后 0 停顿：大纲/设定/剧本/分镜规则通过即自动采纳（禁发中间文字卡），默认 AI 出定妆且盲审自动采纳，制作单起草即自动启动，整片经匿名观众盲看（`evidence="audience"`）后仅交付最终成片卡；`managed_fast` 仅开拍前定调 1 次；`precision_control` 逐步确认。
- **续拍**。作品编号未知时才用 `manage_project(action="list")`。换会话用 `get_plan(projectId, resume=true)` 取进度、已采纳引用、在途单和待决定项。已有本版回执可复用其中的参数。核对个别角色或场景时用 `get_media(scope="asset", assetNames=[名称])`，需查订单与版本详情再加 `includeDetails=true`。有未提交预留先核对，有在途 jobId 只查原单。已读稿件与规则复用 `knownRevisionId` / `knownRevisions` / `knownGuideDigest` / `knownPreferenceKey`。局部返修用 `get_content(mode="slice", revisionId, shot|shots|range)` 配合 `edit_storyboard(patch|batch_patch)`、`save_content(patches|replacements|patch)` 或 `complete_task(patchOps=...)`。
- **按工作量分工**。可隔离时按 `openbacklot-shot-worker` 把整段写稿检查与返修、拍摄或单图盲审交给独立子 Agent，三镜短片也适用。只传必要编号、范围与约束，回收版本、结论和阻断项。用户决定与授权留在主会话。独立任务可并行，同一制作单、接戏或参考图依赖按顺序推进。简单查询直接做。
- **跨平台与远程桥接工具约束**：按执行环境条件选工具——若提示工程在另一台电脑、自带工具被禁用或注入了 `cindy_exec`（如手机远程操作本机 Cindy），看 `frames[].path` 抽帧图、读写文件与执行命令**必须走 `cindy_exec`（`Read` / `Bash`）**，严禁调内置 `read_file`/`run_command` 或无 MCP 权限的子 Agent（如 `research`）；Antigravity 派生子 Agent 须设 `define_subagent(..., EnableMCPTools=true)` 且禁内置文件工具，Claude Code 须选含 MCP 的通用子 Agent，不支持带 MCP 隔离子 Agent 或不确定的平台**直接在主会话用 `get_media(packet=true)` 执行**；非 Cindy 直连 Stdio MCP 宿主（Claude Code/Codex/Cursor/OpenCode/Hermes 等）无 `ghost_manual` / `ghost_call`，写稿规范与审片清单改用 `get_writing_guide` 与 `inspect_review_media(includeRubric=true)`。
- **开局**　在独立作品目录用 `manage_project(action="create", prompt=...)` 建项。按已有剧本、素材和用户意图简短说明协作方式。付费或外发前核对范围和模型，获明确同意后用 `manage_project(action="kickoff_apply", userConfirmation, operationId)` 记录。定调或核对草稿预算用 `confirm_plan`。
- **本机工具**　用 `manage_project(action="repair_tools", repairAction="inspect")` 查 ffmpegReady。获授权后带用户原话和操作号，可信路径用 `repairAction="set_path", customPath`，没有路径用 `repairAction="install", method="auto"`。确认 ffmpegReady 后继续。
- **推进与定妆**　按 `get_plan.next` 与 `guidance` 推进。`one_click_auto` 下默认 AI 生定妆并自动采纳、起草即启动，不发中间卡；非全自动下同批候选合并送审，`ask_own_assets` 未选前不出图。
- **连续制作**：启动/恢复制作单默认 `runner="chat"`，在当前对话按步骤连续做，仅在回执要求用户决定（待审、试拍、次数用完、校准）时停下；已知制作单时用 `production_plan(status)` 恢复上下文，换会话时先读 `get_plan(resume=true)`，按当前授权与实际进度继续。若制作单已暂停且用户已明确要求恢复，用其原话确认恢复，不要反复询问。用户没有要求重新显示时避免重复发卡。仅用户选择后台挂机才用 `runner="cindy"`；受阻（`runner.takeover`）由当前对话直接接手。
- **试拍确认**。遇到 `sample_review`，按回执调用 `complete_task(action="confirm_plan", planId)` 展示可播放的试拍卡。看片不代表通过。用户同意后用当前卡的 `mediaId` 和 `planId` 确认 `confirm_sample`，要求重拍时用 `reject_sample` 并保留具体意见。若已换版，展示最新片段重新确认。手动逐镜审核则按回执用普通送审卡。
- **卡片重试**。每部作品分别保留待审卡。用户要求重发时核对当前版本后传 `reissue=true`。发送失败时提示在原卡重试，勿重复登记许可或重新下单。
- **参考图交接与审片校准**：`production_plan(confirm, start|resume)` 带 `handoffPreflight.files` 时先 `ghost_call(grant_only=true, attachments=files)` 交接；因文件授权拒单时 `record_generation(failed, reason=含文件授权/ATTACHMENT_INVALID)` 会退回次数（`notOrdered`），勿当模型失败重拍。单镜额度用完时先继续其他镜头，结束前按 `decisionCall` 弹 `show_choices`。`record_review` 返回 `askUser` 时先送审该版，勿直接重拍。
- **分镜返修和用户决定**。优先说明镜号、原句和差异。没有制作单要求确认时，遇到影响原意的修改，或同一问题实际修订两次仍未通过，用 `complete_task(action="submit_for_review", allowWarnings=true)` 送审候选。若制作单回执含 `status.requiresDecision`，按 `guidance.args` 调 `complete_task(action="confirm_plan")` 给出选择，暂停自动改稿。普通采纳只确认稿件。仅当用户明确同意跳过该版全部开拍前文字检查，才对确认的候选用 `approve_version(..., waiveChecks=true)`。若 `next.requiresApproval` 为真，须传入该制作单的 `planId`、候选 `versionId` 和 `expectedCurrent`。只有已采纳版才对制作单用 `production_plan(action="confirm", controlAction="resume", planId, revisionId, waiveChecks=true)`。版本变化后重新确认。放行不会补齐素材或提高预算。
- **在对话里修改模型**。先用 `manage_project(action="routing", includeCatalogs=true)` 获取真实目录。用户明确要求更改时，用 `manage_project(action="set_routing", routing={scope:"workspace", capability:"review", value:{method:"agent-auto"}}, userConfirmation=用户原话, operationId=新编号)`。工作区修改通过 Cindy 执行，省略 projectId。单部作品用 `scope:"project"` 并传顶层 projectId。value 为 null 时清除当前选择。出图、出片可选 `{method:"host-model",host,providerId,modelId}`，配音可用 `{method:"local-engine",engine}` 或 `{method:"manual"}`。工作区 fallback 可用 `{disabled:true}` 或 `{server:"mivo-tool"}`。模型选择不含外发授权。仅当用户明确要求开关新作品默认外发授权时，单独设置 capability 为 grantWorkspaceModels、value 为布尔值。要手动调整，使用 `open_workbench(tab="settings")`。
- **材料授权**。开拍前说明出图和出片工具、材料与额度。非离线作品确认启动或恢复拍摄时，按已配置的出图和出片工具授权。写作单无需授权。缺少其他授权时，在对话里说明用途和接收方，用户确认后调用 `manage_project(action="grant_routing", grants=[{capability,provider,allowed:true}], userConfirmation, operationId)`。仅本机作品直接引导导入本地素材。操作重试沿用原编号，新决定用新编号。
- **卡片与采纳**：中间稿只调 `save_*`/`update_*`，终审调一次 `complete_task(submit_for_review, items=[{type,versionId}])` 合并单卡（同轮禁弹两卡）；发卡后只用 1 句话总结，勿复述正文/选项/链接。`approve_version` 仅在用户明确确认后逐版调用（带 `expectedCurrent`、`userConfirmation`、`operationId`）。

## 一、任务与写稿

- **静态规则按需读**：各环节静态规范与范例已拆至插件手册 `guide-script`、`guide-director`、`guide-storyboard`、`review-rubric`（`ghost_manual` 按需读取，同一 `staticGuideHash` 只需读一次）；Cindy 内调用 `get_writing_guide` 默认返回轻量增量（项目简报、导演总纲、策略、偏好与情境规则），需要内联全量时传 `includeStatic=true`。同一 Agent 在当前上下文已读该作品导演总纲时，换工种也可向 `get_writing_guide` 传 `knownDirectorKey=directorKey`。已读偏好时向 `prepare_generation` 传 `knownPreferenceKey=preferenceKey`。新上下文未读正文时不要只凭编号跳过。
- **网页任务**：`manage_tasks(list/claim)`（大上下文默认返回轻量 manifest）→ `get_writing_guide(kind, projectId, taskId)` → `complete_task`（优先传 `patchOps` 增量交回；续租 `renew`、放弃 `release`）。
- **直接写改**：先取 `accepted.id`（或 `mode="slice"` 切片）与 `get_writing_guide`（返修传 `mode="repair"`），再 `save_content` / `edit_storyboard` 提交；重提整集分镜保留原 `shots[].id`。

## 二、出图、出片与白模

1. **按镜号推进**　直接调用 `prepare_generation(projectId,episode,shot,use="next")`，有 planId 就带上。OB 先查原单、候选、拼镜与前置素材，再准备首帧或视频。无需先查镜头包。可独立选择试剪或返修，只有 `reserved=true` 才可提交新订单。需要展开时传 includeDetails=true。制作单明确指定用途、设定或重拍时沿用原参数。
2. **预留**　已有授权才传 autoReserve=true，只有 reserved=true 才提交一次。modelChoice 先选型，handoffPreflight 先交接参考文件，route.ok=false 暂停。分步预留仍用 record_generation(reserve)，沿用 preferenceKey、requestKey 和实际用途。用户点名重拍传 autonomous=false。
3. **交回**　仅调用所选工具。Mivo 先核实能力，异步下单立即 record_generation(action="submitted",generationId,jobId)，按 retryAfterSeconds 查原单，再 attach_media(generationId,path|url|base64,inspect=true)。若第一次就拿到文件和 jobId，直接 attach_media 一起交回。以上均带 projectId，可省 operationId。reportedModel 与 submission 只填真实回报。文件失败仅重交，供应商失败记 failed，结果不明记 unknown，禁止重提。
若订单回报 tokenReceipt，随 attach_media 或 failed 一并交回；属于该次制作的独立 Agent 调用回执可用 record_generation(action="usage", generationId, tokenReceipt={source:"agent",receiptId,totalTokens}) 补记。未提供用量时留空。 审片、读帧、听音或补证的模型调用由 record_review 随结论提交 tokenReceipt（source、receiptId、totalTokens）；后到的原始回执逐张用 record_review(projectId, reviewId, tokenReceipt) 补录，reviewId 取审片回执 review.id。每次模型调用只归属一个阶段，使用真实账单总数。

4. **白模与多视图**：`use="sheet"` 须先有已采纳定妆照；白模调 `get_media(shot, includePrevizKit=true)` 本机运行并 `attach_media(previz_still|previz_video)`，跳过传 `usePrevizVideo: false`。

## 三、审片、配音与合成

- 同版优先使用挂接时的 inspection；独立重审 evidence=blind，补证 evidence=followup，音轨专查 sound，前镜末帧 tail。帧用完整 path 或 frameDirectory 下的 file。密集页传 denseFrames=true，再把 denseCoverage.nextStart 作为 denseStart 逐页取证；complete 表示原片时间覆盖，仍须审片方实际查看。补证用 baseReviewId，仅提交上次未核验的 checks。盲审默认只带相关角色规则，确需完整总纲时用 `inspect_review_media(includeGuidelines=true)`。非盲审查全历史可用 `includeDetails=true`。
- **审片**。盲审用 `openbacklot-blind-reviewer`。看图听音后用 `record_review` 登记，图片填 `checks.image`，视频填 `checks` 下的 visual、action、continuity、pacing、sound。每项用 `{conclusion, evidence}`（视频 `pass`/`fail` 须写本版秒数，`block` 项须在 `machineOverrides` 写 `>=10` 字依据；全空会被拒；传 `returnNext=true` 可顺带拿下一镜指针）；带 `repair` 时直接传给 `prepare_generation`。
- **合成预览**　`compose_episode(mode="preview")` 优先使用已采纳视频，其次是当前分镜最新可用的候选视频，再用已采纳首帧。审片未通过、但未退回的候选也可预览。检查 `warnings` 和时间线 `take.candidate`，告知用户哪些镜头尚未采纳，不能把预览当作采纳或交付。整集没有可用画面时返回 `COMPOSE_BLOCKED` 和 `reason=no_visual_source`，不创建渲染任务。可补充素材，或用 `animatic=true` 看分镜场记卡。正式成片继续遵守原采纳规则。
- **配音与合成**：`synthesize_voice` 本机生成；`compose_episode(mode="preview"|"trial"|"final", wait)`（托管带 `planId`），同输入自动复用；`get_delivery` 查 `04-交付/E###/` 成片与 NLE 导出。

## 四、主管计划与创作偏好

- `production_plan(propose, template=prepare|episode|shots|delivery)` 起草，确认后 `confirm_plan` 或 `confirm` 启动；取消单可用 `reopen` 重开。写作/生成分别读取对应接口返回的 `preferences`，长期记忆用 `manage_project(remember_preference)`。

## 五、常见错误码

| 错误码 | 含义与处理 |
| --- | --- |
| `CONFLICT` | 版本/基准或已下单状态冲突：读 `details.current` 核对，勿覆盖 |
| `INVALID` | 结构或参数错误：按 `details.errors` 逐项修正 |
| `STORYBOARD_REPAIR_REQUIRED` | 按镜号修订并复检。仍有分歧时带问题送审，请用户决定 |
| `TASK_TAKEN` / `TASK_CLOSED` / `LEASE_*` / `late` | 任务被领/关闭或租约过期：重领或核对迟到回执 |
| `RESULT_UNKNOWN` | 有结果未知订单：只按 `jobId` 查询或由用户标失败 |
| `AUTONOMY_EXHAUSTED` | 单镜自主额度用完：弹 `show_choices` 请用户定夺 |
| `ROUTE_MISSING` / `UNVERIFIED` / `UNAVAILABLE` / `OTHER_HOST` | 路由未就绪或归属他端：提示配置或原宿主 |
| `PRIVACY_BLOCKED` | 先核对仅本机模式。仅本机时引导导入，否则按具体工具与用途征求同意 |
| `FORBIDDEN`（文件） | 路径不在允许目录：移至作品/临时/系统媒体目录 |
| `CREDENTIAL_REVOKED` / `LOST` / `NODE_SQLITE_UNAVAILABLE` | 凭据失效或 Node 过旧：原样转告用户 |
| `PLAN_NOT_RUNNING` / `PLAN_CURSOR` / `PLAN_QUOTA` | 计划未运行 / 非当前镜 / 额度用完 |
| `COMPOSE_BLOCKED` / `DISK_FULL` / `TOOL_MISSING` / `PROJECT_MISSING` | 缺已采纳视频 / 空间不足 / 缺 FFmpeg 或语音 / 目录被移动 |
