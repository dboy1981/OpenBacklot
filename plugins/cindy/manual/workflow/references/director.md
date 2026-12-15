# 导演自由模式与逐单追踪

## 整集复盘

用 `get_media(projectId,scope="episode",episode,audit=true)` 一次查本集镜头视频的历史订单、复审、采纳版来源和用量。首拍和重拍按服务商及任务号去重，缺号、在途、预留单列，不能由版本数推算实付。rechecks 是同版已有非待核验记录后再次审片的次数，afterPending 是待核验后的记录，两者均不等于浪费。reuseRate 是当前有效采纳版中可证实由本机返修或静帧转视频得到的比例，来源不全或没有采纳版时留空。turns 只含唯一归属本集的整轮用量，可能包含编剧和剪辑。receipts 是镜头视频的逐单和审片回执。不要相加，缺失不当作零，不从 Token 推测收费。`remaining` 是从当前版本继续还要做的事：reuse 可直接复用，waiting 的原单未结先查原单，verify 有候选先看片，retake 要补拍（采纳版基于旧分镜也算）。`newVideoCalls` 分别给出候选能用和不能用时的新增镜头视频次数，`fromScratch` 是从零拍一遍的次数，两者不要混用。只数镜头视频，首帧和配音没有估，`cost` 为空表示没有可靠报价。说“不需要新增视频生成”时，不要说成没有付费调用。`requirements` 核对必须看见的动作有没有原片证据，来源是开局原话和分镜里写明要拍出过程的动作，作品没有这类要求时不出现。state 含义：confirmed 审片记录里看到了过程，evidence 给出版本和起止秒；result_only 只拍到动作完成后的画面；not_met 记录写明没有；unknown 还判断不了，reason 说明缺什么（没看过、只有标注、动作一项没核对、记录没提到）；no_footage 还没有原片。已采纳的版本说了算，别的版本里有时列在 candidate。按 next 先看片，缺证据不等于没拍到，result_only 和 not_met 也不自动补拍。`requirements.cuts` 再核对这些动作有没有完整进到已合成的版本：看交付用的成片（已采纳的优先）和比它新的预览，`inCut` 是完整在片子里的条数，有问题才列 items。state 含义：cut_off 被剪掉一部分，missing 是缺的原片秒数，fix 是最小改法（延出点或提前入点）；not_in_cut 这一段没进片子；split 被别的画面隔成两段；obscured 压在转场上；too_fast 加速后不到半秒；other_take 片子用的是另一版，那一版没有同样的记录；sound_replaced 原片声音被配音换掉或静音，要在成片里重新听；unrecorded 是早先合成的版本没记入出点，重新出一版预览再核对；untimed 证据没写时间。`sourceUnverified` 是原片上还没确认的条数，这些在成片里也下不了结论。刚合成的版本有问题时，`compose_episode` 回执直接带 `cutCheck`，查合成状态时在 `cutChecks`，没有问题就不出现。fix 只改剪辑、不新增生成；已采纳的成片不自动重剪，由用户决定。inCut 只说明原片上的证据留在了片子里，成片本身仍要看片。`decisions` 是本集的决定记录，最近的在前，没换过版时不出现。每条是某个位置在用的版本换了一次：镜头的画面、配音、首帧，或者预览和成片。kind 含义：replaced 换了一版；withdrawn 撤下后暂时没有可用的；declined 候选被退回，在用的没变。已采纳的版本说了算，新版到了但旧版仍被采纳时不算换版，之后的采纳记在 confirmed。`why` 是当时记下的原因，只引用记录原文，source 说明出处：decision 采纳、撤下或退回时写的话；order 新版订单指明是为哪次审片重拍的；review 前一版没通过的审片；cut_plan 剪辑方案里这一镜的备注；related 两版成片之间某一镜的决定。`why` 为空表示没有记录，向用户说“未记录”，不要替它补一个理由，也不用为了填它另写日志。预览和成片的 `changes` 列出两版合成时间线的差别（顺序、换版、配音、原片区间、速度）；`after` 是审片对新版写的话；`inCut` 是这一版在交付用的片子里的秒数，可以从成片时间码回到这条决定。想让以后查得到原因，退回或改采纳时写备注，改剪时在剪辑方案的镜头上写 note。

## 交片、接戏和找素材

- 已获授权使用 Cindy 隔离审片时，在交片的 `attach_media` 参数中加 `dispatchPerception=true` 即可一并初检并派发。只做本地初检仍用 `inspect=true`。不要同时另派审片。宿主沿用已配置的选模方式。未派发或预算不足时看本地抽帧和提示。
- 在途看 jobKey，不重复派发。按镜号续作时看 visualObservation，或用原 mediaId 调用 `inspect_review_media`，不要再次加派发参数。核对 openingState、tailState、continuity、问题时间和 minimalDelta。recheckContinuity 表示接点已变化。模型建议不自动送给生成工具。根据实际证据登记 record_review，没看到或没听到的项目按 unverified 处理。
- 若 facts.actionGap 存在（旧版可查 guidance.actionGap），按 evidence 核对实拍缺口，按 target 核对完成标志。有匹配旧片时可用 inspect_review_media，带 evidence=reuse、旧片 mediaId、compareMediaId=facts.reuseTarget 和标记 window 做本机对照。按 comparison.joins 的 row 查看 comparison.preview。每行左两帧在接点前，右两帧在接点后。先核对 flags 提示的差异。按相同时间替换只是一种预览，仍需核对动作、视线与声音，unknown 表示证据不足，不为局部取帧登记整镜审片。出现冲突时重新读取镜头包。决定返修时可用 prepare_generation(use="video",repairMediaId,repairFocus)，无需为其他创作选择解释理由。授权范围不变。
- 已判失败的镜头会按可用时段核对能否本机试剪。手工标记优先，记录审片时显式传 highlights 可替代建议，传空数组可放弃本次建议。只看抽帧、局部、静音证据缺项时不得推断其余画面完整可用。执行试剪前核对片段和声音接点。
- 用户给一条片子说“参照它的剪法”时，它是参考片，不是素材：用 `compose_episode(action="edit",projectId,episode,cutPlan={op:"reference",path})` 登记并读回带时间码的观察，写法见 edit 手册第 25 条。参考片挂不到镜头上，对应的动作和声音用下一条在本剧素材里找，缺的再按授权补拍。
- `get_media(projectId,episode,query="林夏 回首")` 在本集已有画面记录里查找，也可以写整句“林夏转身看向车窗”。空格分开的词须同时命中一条证据，姓名、对白和数字按原文找，常见动作会带上近义词，记录写明“没有回头”的不算。原词命中在前，其次按采纳状态和是否有时间段排序，最多三条。`via` 说明是按哪个近义词命中的，`verify` 列出要看片确认的事，`margin` 是区间前后还剩的原片秒数。审片时逐项写下的依据也在查找范围内，只记了时间点的命中带 `at`，前后看片定范围。需要完整动作时在查询里写“至少 2 秒”，不够长的片段进 `clues`，只当线索。整句加引号（`query="\"回首\""`）只按原词找。失败版只返回已标注片段。`coverage.unseen` 大于 0 表示还有原片没人看过，不能说缺这个镜头；全部看过仍没有，才算缺镜头。

## 做一镜

已知镜号直接调用 `prepare_generation(projectId,episode,shot,use="next")`，已有制作单带 planId。自动选择用途时优先处理原单、待审候选、可用片段和缺失素材。只有已授权且要预留才加 autoReserve=true，返回 reserved=true 才能提交。需要完整镜头资料时加 includeDetails=true。明确指定视频、重拍或需要对照稿件时沿用下述方式。

准备首帧、尾帧或视频时先读 creativeContext。它只供导演核对，提交给模型时仍按 request 发送。场初位置看 sceneStart，本镜初态看 start，end 只列有记录的变化或补充。previousEpisode 只取上集已采纳的人物信息。previousPlannedEnd 和 nextPlanned 是分镜安排，实拍依据看 previousTailState，必要时执行 previousTailCheck。跳时和换场不沿用相邻状态。priorIssues 按检查项列出失败次数和最近一版证据，已复核通过的版本不再计入。truncated=true 表示摘要有省略，按需用 get_content 读取对应的分镜、调度或设定，用 get_media 核对素材。没有记录的状态留空。

- 默认走模型适配。先看本镜需要观众看懂的动作和结果，判断机位能否覆盖动作。脚步打滑用全身景别，眼神反应再切近景。多人动作和台词抢时间时主动调整分镜，对已有定稿按原流程修订。切点、时间和模型能力以实际工具为准。
- 调用 `prepare_generation(projectId,episode,shot,use="video")`，看 request、direction.notes、路由、参考图和订单。自动适配把明确的落幅写进最后一拍，没有明确落幅时尝试使用 end_state。需要对照原稿和模型适配稿才传 includeDetails=true。
- 需要更强的导演控制时用下面的 director 对象。选定稿为 request.prompt，按原文发送，空格和换行保留。机位、景别、动作、对白、声音和镜尾在稿内写清。它只影响这次拍摄，后续镜头仍走默认适配。参考图只可选本次返回的 mediaId，按新顺序标图号，省略 references 则保持原序。首尾帧、前镜尾帧、白模与参考视频另按请求传入。必需角色和返修参考不能删。遮罩和降级重试沿用自动适配。时长可选，长于授权范围须先解决预算或制作单约束，白模须等长。选择了导演稿仍按原权限、文字检查、外发与在途订单处理。

```json
{
  "projectId":"作品编号","episode":1,"shot":1,"use":"video",
  "director":{"prompt":"固定中景，林夏把车票压在窗台上。她松手离开，最后一秒车票在风里翻起一角。","duration":6},
  "includeDetails":true
}
```

- 已有授权时可在准备时加 autoReserve=true 和 operationId。分开预留时在 record_generation(action="reserve") 带回目标镜、override、requestKey（取自 direction.requestKey）、preferenceKey 及原单所需的其他参数。同一作品和调用者在本次服务运行期间可用校验码复用已核对的导演稿，不必重复发送 director 全文。最近 24 条在内存中最多有效 30 分钟。服务重启、过期或被挤出时带原稿重新准备。冲突则重新看稿，不能盲删校验码。只在预留成功后调用一次实际出片工具。根据它的接口核对参考类型、顺序、时长、画幅和声音，不能静默换模型或漏素材。

- 重排参考图时核对人物名旁边的图号。角色图号与当前素材顺序冲突时只报告期望编号，不改写原文。对白和音效中的例子不会当成画面指令。连场按每拍景别核对关键动作。时间码和构图提示只作建议。
- 原操作号重查会带回订单最新状态。若有 activeOrders、replayed 或 ORDER_IN_PROGRESS，先核对原 generationId 和 jobId，勿重复下单。不同导演稿可分别尝试，仍受制作单、预算和授权限制。

## 接戏与返修

- 同场上一镜的实际镜尾在 previousTailState。接尾帧或沿用上一镜参考时，若只有可用视频而缺少文字镜尾，直接用 previousTailCheck 给出的参数核对尾帧。不要将分镜期望的落幅当作实际镜尾。
- 审片失败时先看回执上的 splicePreview 或 trimPreview，按 workflow/references/finishing.md 核对后试剪。需要重拍时，视频模型适配稿会从本版退回意见、未解决批注、失败时间和已标记保留段中提取重点，最多六项、260 字符。完整意见可查 request.repair.feedback。直传稿保留原文，审片或可用区间变化后重新准备。
- 分镜写明了必须看见的动作（如松开手、手指离开车票）时，逐镜续拍的回包带 `protectedAction`，单镜准备时在 `shotTier.protectedAction`，本镜不提供静图直出。先核对已有原片是否拍到这段动作，没有再只补这一段，补拍仍须授权。
- `modelMatrixAdvice` 和连续失败后的 `failureStrategy` 只在已选路线和已同步的模型目录内给型号建议。`catalog` 为 `unverified` 表示目录未核实，只保留当前路线。目录为空或没有别的型号可换时，改给当前型号上的调整（`adjust_within_model`、`restage_shot`），不要自行换到回包没有列出的型号。
- 型号建议的 `basis` 说明依据：`capability_rules` 是只按能力表；`project_record` 表示本作品同类镜头有实测记录，`records` 给出每个型号审出结论的版数和通过版数。`counted` 为 false 是样本不足 5 版，只供参考，没有改变排序。向用户转述时说分子分母，不折成百分比，也不要据此自行换型号。
- `failureStrategy.precedent` 和合成回执里的 `cutCheck.precedent` 是本作品里同类问题以前的处理结果：处理过几次、用的什么办法、之后复核是否通过、是否被采纳、有没有新增视频订单。它只陈述发生过的事，不代表这次一定适用。先核对前提是否相同，比如原片里有没有拍到完整动作，再决定是否照做。没有先例时不出现，不要补一句。
- 整集复盘的 `audit.experience` 可展开这些依据：`models` 是各型号在本作品的样本（审片没过、用户退回、分镜改了、还没结论各记各的，本地修补、没有订单的导入视频和没回报型号的订单不计入），`repairs` 是做过的返修。都是从订单、审片和决定现算的，不需要另写总结。用户关掉“反馈整理”后这三处都不出现，制作照常继续。
- 准备视频时如果站位帧或道具图没有随请求提交，`request.referencesRemoved` 会列出是哪几张、原本做什么用、为什么去掉，`direction.notes` 第一条也会提示。常见原因是型号认不出、该型号的写法不交代这类参考，或有角色缺参考图改用了文字补位。各型号写法的依据和核对日期见手册 `model-knowledge`。

## 提交与查错

异步工具返回 jobId 就立即登记，不要等成片。若首次返回中同时有 jobId 和文件，可直接调用 `attach_media(projectId,generationId,jobId,path,reportedModel,submission,inspect=true)`。也可用 url 或 base64 代替 path。按单提交和交回可省 operationId。OB 先保存任务号再读取文件，导入失败只重试文件。回执错误用 receipt 补记。分步预留、无订单导入和本地编辑沿用各自操作号。

先登记真实的 jobId。下例是原样发送选定稿的模拟回执。只填写实际请求中可确认的参数。没有实际信息就省略 submission，不得复制计划值当成实测值。

```json
{
  "projectId":"作品编号","generationId":"预留编号","action":"submitted",
  "jobId":"工具订单编号","reportedModel":"真实回报型号","operationId":"唯一操作编号",
  "submission":{"asPrepared":true,"params":{"duration":6,"ratio":"9:16","audio":true}}
}
```

如果最终文字有变化，将 asPrepared 改为 prompt 并填实际提交的完整文字，两者互斥。params 可记录 model、duration、ratio、resolution、fps、seed、audio、nativeAudio、watermark、multi_shots、cameraFixed、quality、mode、negativePrompt、referenceIds（有序素材编号）及 firstFrame、lastFrame、previousTail、referenceVideo 编号。禁止发送密钥、请求头、媒体字节、签名链接及整个原始请求。授权和计费回执沿用原通道。

回执格式错时先保留订单，按 submissionError 修正。以后补交用 record_generation(action="receipt") 带原 projectId、generationId、jobId、submission 及新 operationId，不会重新下单。相同回执可重放，已提交不同记录时拒绝覆盖。

用 `get_media(projectId,scope="shot",generationId)` 只读取指定订单。Cindy 默认显示差异摘要，changed 列出已核实的差异和改动文字片段，unreported 标出没有回报的计划参数。查看完整原文加 includeDetails=true。旧单只展示已有信息。videoTrace.original 是分镜原稿，compiled 是模型适配请求，direct 是可选的导演稿，submitted 是 Agent 回报的实际发送内容。differences 列出能确认的差别。型号名称有别先核对别名。回报不代表供应商内部最终改写。旧单和遗漏项保持未知。不能从订单状态或出片质量倒推实际提交内容。只有在失败诊断和复盘时才读完整稿件。
