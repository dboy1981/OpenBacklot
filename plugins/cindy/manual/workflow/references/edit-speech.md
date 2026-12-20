# 按文稿剪辑与停顿保护

用 `compose_episode(action="edit",episode=1,projectId,revision,cutPlan)`。以下示例为 cutPlan，时间单位为秒。

## 剪掉重录、半句和口误

1. 先用 `{op:"read",scope:"assets"}` 或当前导出编号检查真实声音。精校字幕常省略了说错的话。用 `{op:"listen",id,start:17,end:23,tempo:0.8,thresholdDb:-36,minSilence:0.08,envelope:true,stepMs:50}`。第二个 MCP 内容块为 16 kHz 单声道 WAV，第一块 listening.parts 含原媒体秒数的低音量区间与试听位置 previewAt；`envelope:true` 附 `noiseFloorDb`、`peakDb` 与按 `stepMs`（20–250 毫秒）采样的 RMS dBFS 能量包络。门限 −80 至 −10 dB，最短 0.015–2 秒。只作参考，呼吸、强调、近音和否定须回听。可按顺序拼听保留段，如 `{op:"listen",id,ranges:[{start:17,end:20.1},{start:20.87,end:23}]}`，1–12 段，每段至少 0.02 秒，原声和 0.5–2 倍速试听各限 30 秒。取原片和导出分别用各自编号。
2. 对单个导出区间（0.25–6 秒）加 `align:true`，在该版剪辑记录对应的原片位置前后 0.75 秒内用声音校准。匹配后 alignment 给出 sourceId、原片秒数 sourceStart/sourceEnd、相对记录的偏移 delta、该导出修订的 timelineStart/timelineEnd。遇到切点、变速或不唯一会报告 uncertain。只对本段有效；先核对版本，不能直接把原片秒数当成成片切点。
3. 用 `{op:"script"}` 查行号。传 `{op:"speech_edit",cuts:[{start:1.1,end:1.6}],edits:[{line:1,text:"剪后留下的完整句子",start:0.1,end:1.05}]}` 预检。所有区间与行号都按同一修改前版本填写。可仅剪 1–100 段或仅批改 1–120 句（每句可改 `text`、`start`、`end` 任一或多项）。对照返回的 cues、joins、reviewLines（部分被剪但未改字的原句），确认语义后加 `apply:true` 和同一外层 revision 原子保存。无需手写或搬运 SRT。整句剪掉后不必改字。字幕转为跟随，弹卡、图片层、音效、透明动效同步移位；跨切点动效按源帧跳过删段。可一次 undo。独立旁白、曲线变速、转场、换画或切中独立视频叠层时按提示单独处理。导出后用 listen 或 `seam(start,end)` 复听复看。

## 人物与插图同框

`{op:"motion",action:"add",placement:"overlay",template:"knowledge_stage",start:0,end:12,assets:{primary:"左图编号",secondary:"右图编号"},stage:{layout:"host_compare",heightRatio:0.29,details:[{start:3.3,end:6.2,side:"left",label:"局部放大",crop:[120,70,500,310]},{start:6.2,end:10.6,side:"right"}]}}`。默认保留人物，details 用层内秒数指定最多 12 段全屏细节，其余时间两图只占顶部。可设 primaryCrop、secondaryCrop、cropShape。纯文字提示用同模板 `title:"颜色存疑",badge:"91",stage:{layout:"host_note",items:[{at:3.9,title:"颜色存疑",sub:"91 不是分数"}]}`。先取帧核对头顶安全区。

## 整句与停顿

1. **缩短停顿**。用 `{op:"pauses",min:0.8,keep:0.3}` 预查内部停顿。默认按原声底噪测量，可传 detection="strict" 使用固定的 −45 dB 门限。跳过首尾、静音片段、已换画面和已标注反应，给对白两侧各留 0.12 秒。固定字幕最后一句结束前不缩短。没有标注时无法识别表演意图。
   - 返回 count、removed、protectedCount 和前 10 个拟删除区间。用户要剪时沿用 revision、检测参数和返回的 token，加 apply=true。整组音画同时剪，可撤销。一次最多 100 处，时间线最多 500 段。min 为成片 0.4–60 秒，keep 至少 0.2 且比 min 小至少 0.05。
2. **按文稿剪辑**。已有 SRT 时直接用 `{op:"script",query:"关键词",offset:0,count:12}` 搜索。query 可省略，filter 可填 all、suggested 或 review。只看重录建议用 `{op:"script",filter:"suggested"}`。line 是当前版本中的句子编号，分页或搜索不会改变它。suggestion 标出相邻重复或独立犹豫词，review 提醒复核数字、否定、改口等风险。根据用户的目的和上下文判断，避免删掉有意强调。工作台可逐句试听原声。
   - 无字幕且本机有 Whisper 和模型时，用 `{op:"transcribe",language:"zh"}` 启动离线转写。可指定 en 或 auto。只处理有声且未静音的视频，复用同一源片的识别结果，按现有入出点和速度换算。缺少可靠词边界的残句可能被略过。用 read 查看原任务，完成后沿用新 revision 读取 script。保留到素材库的 SRT 最多 120 条，默认仅用于剪辑。需要显示字幕时在 patch 中加 `{op:"settings",burnCaptions:true}`。
   - 用 `{op:"cutLines",lines:[1,4]}` 按当前文稿编号批量剪掉整句音画，剩余字幕进入跟随模式。与未选句重叠、删除全部或版本过期会拒绝整组。操作后句子重新编号，再次修改先重新取 script。工作台可撤销或重做。
3. **多版本试剪**。已有文稿后，用 `{op:"variants",targets:[15,30,60],keywords:["车票"],pin:[2],pictures:true}` 按当前文稿生成 1–3 个候选试片。仅 targets 必填。pin 指定必留句，keywords 优先匹配重点词。按原序选择完整时间段，去除句间空白，跳过未指定保留的明显重录。重叠或存在改口风险的关联句可能一起保留。仅按语句边界和关键词筛选，复核成片语义和字幕。时长以实际输出为准，无法容纳必留句会报错。加 planOnly=true 可先只看选句，不启动渲染。
    - 默认根据图片文件名中的词匹配原文，在右上角显示画中画。可传 labels 以图片素材编号为键、关键词字符串为值，或传 pictures=false 禁用自动匹配。手选时用 patch 的 `{op:"set",clip:1,picture:"图片编号"}`，null 移除。
    - 原时间线保持不动。用 read 加 jobId、waitMs 等待完成，按 job.results 中的编号核对 outputs 里的 variant、实际时长和 file。相同选句只生成一份。用户选择后用 `{op:"adopt",id:"候选编号"}` 应用到原版本，再正式导出。过期候选可以播放下载，不能覆盖新时间线。
    - 配乐避让使用 patch 的 `{op:"settings",ducking:"speech"}`。默认 auto 按原声音量，speech 按有声片段的文稿时间将配乐振幅降到约 30%，不依赖字幕烧录。没有可用时间时回退 auto。off 关闭避让。

## 本机转写工具

缺少本机转写时，调用 manage_project(action="repair_tools",tool="whisper",repairAction="inspect")。已有可用时间稿时直接使用。需要安装时说明下载内容，用户同意后用 install，附 userConfirmation 原话和新 operationId。running 时用 inspect 加 options.wait=true 查询同一次安装，验证通过后接回原任务。

模型和加速后端由口播、文稿剪辑、歌词与短剧字幕共用。检查结果的 active、model、engine、verifiedDevice 分别表示生效选项、模型、引擎及验证时检测到的设备。查询模型、比较配置时只 inspect。用户指明要切换时从 choices 读取 id，未安装的先说明下载来源与 mb。按授权调用 manage_project(action="repair_tools",tool="whisper",repairAction="install",options={modelId:选项编号},userConfirmation=原话,operationId=新编号)，恢复自动选择传 "auto"。检查回执确认 active，失败时保留原选择。可选 Python 环境需本机单独配置。带 speaker 的转写可用于区分接话，标签仅在同一原片内有效。
