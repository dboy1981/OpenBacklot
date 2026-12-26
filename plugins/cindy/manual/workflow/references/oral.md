# 原始口播精剪

缺少本机转写时，调用 manage_project(action="repair_tools",tool="whisper",repairAction="inspect")。已有可用时间稿时直接使用。需要安装时说明下载内容，用户同意后用 install，附 userConfirmation 原话和新 operationId。running 时用 inspect 加 options.wait=true 查询同一次安装，验证通过后接回原任务。

模型和加速后端由口播、文稿剪辑、歌词与短剧字幕共用。检查结果的 active、model、engine、verifiedDevice 分别表示生效选项、模型、引擎及验证时检测到的设备。查询模型、比较配置时只 inspect。用户指明要切换时从 choices 读取 id，未安装的先说明下载来源与 mb。按授权调用 manage_project(action="repair_tools",tool="whisper",repairAction="install",options={modelId:选项编号},userConfirmation=原话,operationId=新编号)，恢复自动选择传 "auto"。检查回执确认 active，失败时保留原选择。可选 Python 环境需本机单独配置。带 speaker 的转写可用于区分接话，标签仅在同一原片内有效。


收到主播原片、重录、停顿、说错话或插图需求时，使用 `compose_episode(action="oral_cut", projectId, episode, oral={...})`。已有分镜的交互式节奏调整请调用 `open_workbench` 引导用户前往控制台。口播只需要本地作品，可用 `manage_project(action="create", title="…")` 新建空作品，从第 1 集开始，不需要剧本、分镜、模型订单或开拍授权。

1. 先看 `service_status.oralAsr`。对已授权的聊天素材，受管地址先由 Agent 使用 Cindy 的 `resolve_local_path` 获取本机文件。若路径不在 OB 的允许目录，先将已获授权的文件复制至作品目录或本机临时目录。使用真实的本机绝对路径，避免在上下文中传递视频字节。不要把受管地址或附件指纹当作文件路径。
2. 传入 `oral={mode:"analyze",sources:[{path:"/…/原片.mp4"}],images:[{path:"/…/配图.jpg",label:"红茶,茶汤"}],language:"zh"}`。按顺序输入最多 32 段带音轨的 MP4、MOV、WebM 和 128 张 PNG、JPEG、WebP。图片可省略。提供外层 `operationId` 可重试同一请求。每个视频可带真实 `segments:[{start,end,text}]` 跳过转写，缺省尝试本机 Whisper。用 `asr:false` 仅分析静音。未成功识别时检查 warnings，不得虚构台词。
3. 后续传入外层 `sessionId`。若 state 为 running，使用 `oral={mode:"status"}` 和外层 `wait:12` 等待同一次任务。要取消时用 `oral={mode:"cancel",jobId}`。拿到 failed 或 interrupted 先处理错误。摘要不含全稿，避免重复读取已经检查的部分。
4. `oral={mode:"read",section:"segments",sourceId:"v1",offset:0,limit:40}` 按 nextOffset 取下一页。先通读简短的带时间码转写，再按需读 words、silences、cuts、flags、keeps、images、overlays、captions。前两者按原片单独查询。检查说错后重来、重复、半句话、数字、否定、专名与需保留的强调。对疑点用 `oral={mode:"sample",sourceId:"v1",start:1,end:5}` 取最多 30 秒的原声与三帧小图，按需实际回听，核对句头句尾。证据不足先留原声并标注，原片没有正确说法时提示补录。
   - 按编号选句时先读 `oral={mode:"read",section:"sentences",sourceId:"v1"}`，分页编号按该原片的转写段排列。带最新 revision 提交 `oral={mode:"revise",keepSentences:{sourceId:"v1",ids:[1,3]}}`，只保留所选句子及短气口，顺序不变。已有手动删除或保护区间时先核对，改转写后重新读编号。
5. 插图先以 `oral={mode:"sample",offset:0}` 查看每页最多 12 张的缩略图，按 ids 行序识别内容。给图片补充简短语义标签，结合口播、跳切与主体构图安排，不合适的图可不用。标签和转写匹配只提供初选。配图落在主播提到该产品、图表或步骤的那一句，不要在半句话中间随意插入。画面约 4–7 秒有一次变化即可，可用配图、弹卡或轻微推近。每句只高亮 1–2 个关键词。
6. 改剪时带外层 `revision`，例如 `oral={mode:"revise",remove:[{sourceId:"v1",start:3,end:4.5,reason:"主播明确重说"}],protect:[{sourceId:"v1",start:8,end:9}],labels:{i1:"红茶,茶汤"},overlays:[{imageId:"i1",sourceId:"v1",start:6,end:8}]}`。所有时间均为秒。输入范围相对于该原片，输出 overlays、captions 相对于成片。protect 优先于删除。remove、protect 和 overlays 各自整组替换，省略则沿用，传空数组清除。追加前读 remove、protect、manualOverlays。labels 按编号合并，`transcripts:{v1:[{start,end,text}]}` 替换该原片整份转写，适用于细分句内切点或纠正识别错字。不要只改字幕掩盖主播原声。可选 `options` 按项合并，默认 `{minPause:0.85,keepPause:0.36,trimSilence:true,trimFillers:true,trimRepeats:true,autoImages:true,imageDuration:2.8}`。每次修订后使用新的 revision。
7. 以 `oral={mode:"render"}` 和外层 `mode:"preview"`、`sessionId`、`revision` 生成试剪并核对音画、切点、图文对应。用户要成片时使用外层 `mode:"final"`。两者都是同集独立候选，返回 output.file 和可用的 output.srt，已有版本和原片不动。仅在用户明确要求采纳时采纳。使用同一修订和模式可复用成品。
8. **荧光逐词字幕与要点弹卡**（需要本机 Chrome/Chromium）：在 `analyze` 或 `revise` 中可附加：
   - `captionStyle:{preset:"neon_highlight"|"box_pop"|"clean_karaoke"|"minimal_bar"|"none", position?:"bottom"|"lower_third"|"center", accentColor?:"#facc15", maxCharsPerLine?:16, emphasisWords?:["关键词"]}`。优先使用本机 Whisper 实测逐词时间；无逐词数据时自动按句估算并标 `captionWordsEstimated:true`。传 `captionStyle:null` 清除。
   - `callouts:[{sourceId:"v1",start:12,end:15,kind:"badge"|"stat"|"quote"|"bullet_list"|"chapter",title:"3x 提速",body?:"本地逐帧合成",items?:["要点1"],anchor?:"top_right"|"top_left"|"lower_third"|"center_card",theme?:"midnight"}]`。时间相对于源片，随剪口自动投影到成片，与全屏插图重叠会在 flags 提示。
   - 可用 `oral={mode:"read",section:"captionWords"|"callouts"|"captionStyle"}` 读回核对。渲染后同时保留 `.srt` 软字幕轨。
