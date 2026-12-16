# 漫剧制作

- **建单与整集原画策略**：用户要用漫剧方式制作时，在已有定稿剧本或分镜的作品调用 `production_plan(action="propose", template="delivery", episode=1, motionComic=true)`，沿用本单预算和审核设置。漫剧默认遵循作品首尾帧策略：若当前 `firstFrame=false`（如 `one_click_auto` 默认关闭首帧），预演将以场记卡占位且缺图镜不会走本机 2.5D；仅当用户明确要求先画整集原画且出图模型已授权时，可先用 `manage_project(action="kickoff_apply", options={firstFrame:true}, policies={firstFramePolicy:{mode:"on",frameOrder:"first_only",autoAdvanceAfterPass:true}}, userConfirmation=用户原话)` 开启，未授权时严禁擅自开启外发，可复用已有原画。
- **自动镜头分配规则**：系统只将同时满足「已有已采纳原画 + `first_frame_source="independent"` + 无画内对白（或 `speech_mode="voiceover"` 且已有正式配音）+ 非连场 + `action` 无手物状态变化与大动作动词 + 防 PPT 护栏（连续静图 ≤2 镜）」的空镜、道具特写、`≤2.5s` 静态反应镜或 `≤4.5s` 画外音镜自动分配为本机 2.5D（`still`/`micro` → `local_motion`，0 视频调用）；开场钩子、高潮反转、物理打斗与画内对白镜自动保留视频生成预算。
- **整集原画联看与对白测时**：按 guidance 调用 `compose_episode(mode="preview", animatic=true, planId, episode, wait=120)`。用 `production_plan(action="status", planId)` 的 `motionComic.sheets.pages` 按 `seqs` 看图，对照 `checks` 中的占位、重复构图和接戏镜号。`comparisons` 只提示相似度和光色，核对造型、视线和情绪要看画面；未实测台词和场记卡不能记为通过。
- **超时修订与执行**：遇到 `comic_timing`，读回指定版本，参考 `next.suggestedPatches` 修订镜长、拆镜或换配音，核对片长、时间码和接戏，仅保存候选并复检；正式送审沿用版本确认与控制台。`local_motion` 直接按 guidance 调用 `attach_media`，不另开视频订单；新候选仍须审片。
- **游标串行批跑控本**：整集首帧原画与逐镜出片受制作单游标（`PLAN_CURSOR`）顺序约束。勿并发预留多镜或 1 镜 1 次唤醒主会话；优先按 **3–4 镜一组委派给单个独立短上下文子 Agent 串行完成**（生图/下单、`wait_result`、交片与盲审），每批仅回 ≤300 字 JSON 回执，减少主会话缓存重读与上下文膨胀。
