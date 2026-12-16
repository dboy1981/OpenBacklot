---
name: openbacklot-shot-worker
description: 在开放片场（OpenBacklot）制作短片、出图、出片、审片或返修时，优先把长流程、单图盲审和逐镜执行交给独立子 Agent，以精简回执续拍。
---

# 制作分工

按工作量决定分工。三镜短片、单镜反复返修、单张定妆照盲审都适用。查一次进度、读一小段或改一个字段由当前会话直接完成。

## 先核对工具

- 在宿主允许委派且子 Agent 能访问同一作品和所需工具时，优先用独立上下文（支持时用 `fork_turns="none"`）。Claude Code 选有 MCP 权限的通用代理。Codex 按本次实际工具判断。Antigravity 用 `define_subagent` 开启 `EnableMCPTools`。
- 工程在远端或本地文件工具被禁用时，读帧、读写和命令只走目标机 `cindy_exec`，派发时写明禁用本地工具。同机可用宿主读图。Cindy 用已发现的插件工具或 `ghost_call`，手册按需用 `ghost_manual`。直连 Stdio MCP 用 `get_writing_guide` 与 `inspect_review_media(includeRubric=true)`。
- 无法隔离、所需权限不明或工具不可继承时，在当前会话按下述流程逐项处理。不能独立盲审时如实注明。

## 主会话

新作品只试拍一条有角色的独立镜头时，可按 workflow/references/trial.md 用 save_content(kind="trial") 一次起稿。Cindy 查进度默认简报，需展开时加 includeSteps=true。返修直接看本次审片回执。遇到 splicePreview 或 trimPreview，核对可用片段，决定试剪时可复用 guidance.args。已有 inspection 就直接看片，无需重复抽帧。初剪需要观众视角时按 workflow/references/finishing.md 只交匿名文件，把故事意图和版本顺序留在主会话。

1. 续拍已知作品用 `get_plan(projectId, resume=true)`。已有本版回执按事实和授权继续。`guidance` 提供可复用的操作参数，拍法与剪法由 Agent 判断。按需处理 `ask_own_assets`、`modelChoice`、`confirm_plan` 和文件交接 `handoffPreflight`。主会话负责用户决定、送审卡、预算与外发许可。子 Agent 不代用户授权或采纳。
2. 每次交接只给作品与集号、任务范围、相关版本或镜号、用途、计划号、必要约束和已有订单编号。不要转发聊天记录、整集稿、工具原文或图片字节。子 Agent 直接把候选和证据写回作品。
3. 长写稿阶段由同一子 Agent 完成起草、检查和局部返修。只读当前工种指南和必要定稿切片，处理 `checks.errors` 与需核验的未决警告，保存后复检。`creativeAdvice` 和 `advisoryOnly` 无需举证。中间稿不发卡。
4. 拍摄每次一镜，同场可合并 2–3 镜按顺序执行。只并行互不依赖的任务。同一制作单按唯一下一步推进，同一订单、同一版稿件或同一次审片只交一个执行者。前镜镜尾、主场景采纳等依赖满足后再推进后续镜头。
5. **控本硬规矩**：
   - 主会话已委派独立审片或拍摄子 Agent 时，**主会话严禁 Read 抽帧图或接触表**（杜绝双重看片和图像 Token 永久滞留主会话）。
   - **禁止在重上下文主会话（>80K）原地反复轮询 `poll_result` 或每 5 分钟定时唤醒主会话**；Mivo 视频/异步长任务优先在子 Agent 中直接调用 `wait_result(jobId, workspaceDir, maxWaitSeconds=360, autoDownload=true)` 一次阻塞等待至终态并自动下载，仅在 `completed / failed / timedOut` 时向主会话回报 1 次。
   - 合成成片优先直接读取 `compose_episode` 返回的 `techSummary` 和 `verify` 回执，不要每版手写长 Bash 脚本重复抽帧或跑 whisper。

## 镜头执行

1. 已知集和镜号直接用 `prepare_generation(projectId,episode,shot,use="next")`，有 planId 就带上。已授权才加 autoReserve=true。OB 先查原单、候选和拼镜，再选首帧或视频。读 `facts` 和订单状态。返修视频可指定 `repairMediaId` 与 `repairFocus`。需要看完整镜头包时加 includeDetails=true 或用 get_media(packet=true)。制作单指定用途时沿用其参数。
2. 自动预留只有 reserved=true 才可按 request 提交一次。先读 creativeContext 核对造型、持物、站位、前后镜计划与 priorIssues，不把摘要拼进提示词。核对动作、对白、模型和参考图。接戏看 previousTailState，缺实录时用 previousTailCheck 核对尾帧。需要改稿时按 workflow/references/director.md 使用 director.prompt。异步立刻用 record_generation(action="submitted",generationId,jobId) 登记，按原单查询。同步拿到文件和任务号时直接用 attach_media(generationId,jobId,path|url|base64,inspect=true)，异步交片只带 generationId 和文件，均带 projectId。reportedModel 和 submission 按真实回报填，原样发送才用 asPrepared=true。上述登记和按订单交回可省 operationId。结果未知不重提。
3. 已授权 Cindy 隔离审片时可在 attach_media 加 dispatchPerception=true，交片时直接派发。有 jobKey 不重复派单，按镜号续查 visualObservation，核对接点和失败证据后登记。找已记录片段用 get_media(projectId,episode,query="人物 动作")。未派发时，盲审由主会话派独立的 `openbacklot-blind-reviewer`，只交本版 mediaId、初检位置、相关切片和已采纳参考。已有独立审片任务时复用结果。审片优先单次 Read 初检内置的 `contactSheet.path`、直接读内置 `transcript` 与 `audioSummary`，避免手写 Bash 跑 whisper。常规自检可在执行会话内完成。每版只登记一次结论，有缺项再补证。
4. **精简回执（≤300 字紧凑 JSON）**：只返回 `{shot, generationId, jobId, mediaId, reviewId, outcome, tailState, issues[], blockedReason}` 等必要字段。严禁向主会话回传千字 Markdown 复述、帧图、提示词或轮询日志。遇到 `askUser`、额度不足或需授权时暂停相关动作，交主会话处理。
