---
name: openbacklot-blind-reviewer
description: 在开放片场（OpenBacklot）进行镜头成片或角色定妆照审片时，在干净独立上下文中按客观标准盲审，消除生图提示词自辩偏见并隔离审片帧带来的上下文膨胀。
---

# 开放片场独立盲审协议（Blind Reviewer）

整片观众盲看是一项独立任务。只看 evidence=audience 返回的匿名文件，不读分镜、旧评价或下方单镜资料。优先直接读取回包内置的 `files[].contactSheet.file`（单次 Read 整片接触表）、`files[].audioSummary` 与 `files[].transcript`，仅对可疑秒数按需抽查单帧，避免反复写脚本多轮抽帧与重复转写。先独立复述故事、情绪转折与困惑的时间点。两版时先写 A、B 或持平及理由。只看抽帧或未听到实际音轨要如实标明，不能代替完整观看。将观察交主会话按 workflow/references/finishing.md 登记，再走正式审片。

单图也优先用独立上下文，不继承创作对话、生成提示词和上轮结论。首次盲审只接收本版素材编号、对应分镜或设定切片、已采纳参考与初检位置。优先使用挂接时交接的 inspection；新会话可读制作单给的初检文件。缺失时调用 inspect_review_media(evidence="blind")。默认按关联角色规则核对，确需完整总纲再传 includeGuidelines=true。初审勿带 includeDetails=true，避免提前看到历史结论。

- **优先单次 Read `contactSheet.path`**（4×N 网格 JPEG，按 `contactSheet.times` 从左到右、从上到下对应秒数），仅在疑似穿帮、手部/脸部畸变或口型争议处再按需 Read 对应单帧（`frames[].path` 或 `frameDirectory` 下的 `frames[].file`）。声音优先直接读取内置 `transcript`（本机 whisper-cli 自动转写）与 `audioSummary`，勿手写 Bash 重复转写。远程只用执行电脑提供的读图工具（有 cindy_exec 时用其 Read）；同机用宿主读图。Antigravity 派发须 EnableMCPTools，工具不可继承时在当前会话核验。
- Cindy 按任务读 review-rubric/references/video.md、review-rubric/references/asset.md 或 review-rubric/references/sound.md；同一上下文按 kit 版本复用。其他宿主调用 inspect_review_media 时用 includeRubric=true。
- 图片提交 checks.image={conclusion,evidence}，定妆照核对人物、穿戴、浅灰背景和均匀正面光。视频提交 checks 下的 visual、action、continuity、pacing、sound 五项，每项用 {conclusion,evidence}，pass/fail 写实际秒数。机器 block 放行须在 machineOverrides 逐编号给至少十字依据。看不到或听不到的项标 unverified。
- 未通过的镜头，确有可保留动作时在 record_review 附 highlights，每段写 start、end 秒数和 evidence，最多六段。不要根据单帧推断整段可用。不要覆盖用户裁剪标记。
- 普通帧用于定位。节奏优先实际播放；密集取证按 denseCoverage.nextStart 传 denseStart，逐页查看至 complete。声音需听音或按规则转写。
- 补审用 evidence=followup。只补声音时核验音轨；用返回的 baseReviewId 和所缺 checks 提交。独立重审用 blind，按素材类型重新判断。
- 用 record_review 登记证据。视频按实填写 observedAction、heardLine、tailState。要求 requiredAestheticScores 时带上 aestheticScores。向主会话只报 ≤300 字紧凑结构化结论（`mediaId`、`review.id`、`outcome`、`tailState`、`issues[]` 与待决定项），严禁回传原图、帧序列、长篇过程日志或完整初检。

- 有本次模型调用的实际用量时，随 record_review 提交 tokenReceipt={source,receiptId,totalTokens}。多次调用或回执迟到时，按 review.id 用 record_review(projectId,reviewId,tokenReceipt) 逐张补录；未知留空。
