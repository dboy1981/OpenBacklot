# 技术检测、修复与参考片

用 `compose_episode(action="edit",episode=1,projectId,revision,cutPlan)`。以下示例为 cutPlan，时间单位为秒。

1. **批量技术检查**。传 `{op:"qc",ids:[素材编号,导出编号]}`，一次 1–12 份视频、音频或导出文件，单份也可用 id。看 qc.items 中每项的 error、video、audio、intervals。audio=null 表示无音轨，响度未测得时不填零。按秒列出黑场、静帧、静音，默认每项 8 段。有 nextOffset 时用该项 id 和 offset 续取，count 最大 40。导出区间有剪辑记录时附上最多 3 段来源。检查不会删段或改版本。
2. **并排取帧**。用 `{op:"pair",id:左版,compareId:右版,times:[0.2,1],offsetSeconds:0.3}`。可混用视频素材和导出编号。右侧取左侧时间加偏移秒数，可为负。times 取重叠区内 1–6 个左侧秒数，省略则在重叠区前、中、后取样。看 pair.preview 指向的本机图片，按 rows 核对实际取帧时间。动作连贯性仍需播放核实。
    - 两版录下相同原声时，传 `{op:"pair",id,compareId,sync:true}`，省略 offsetSeconds。取最多 60 秒共同录音，查找 ±15 秒内的固定偏移。sync.checked 是左侧核对范围。多段不一致、静音或重复节拍会返回 uncertain，此时手选共同事件定位。不会自动裁片。
3. **查原片**。用 `{op:"trace",id:导出编号,start:2,end:4}`，也可用 at 替换起止时间查播放头前后各半秒。不传 id 查当前时间线。parts 按片段列出成片区间、原片编号、变速换算后的原片秒数和配图。offset、count 可翻页。候选按试剪时的剪辑记录查，旧记录缺失时不猜测。
4. **长片与批量后台检查**。用 `{op:"batch_qc",ids:[a,b]}`，省略 ids 检查项目中的视频、音频和导出文件。每批至多 500 份。用 `{op:"batch_status",offset:0,count:12}` 查进度、失败数和区间数，按 nextOffset 翻页，最多 50 份。时间点查 qc。运行中按 job.id 取消，重开项目后按 `{op:"batch_qc",resumeId:qcBatch.id}` 接续中断、失败或取消的批次。保留最近一批的续查记录。长片每 120 秒保存一次区间检测结果，复查文件完整性，整轨响度仍按完整文件测量。
5. **切点联看、区间抽段、联系表与混音**。切点用 `{op:"seam",id,clip:1,radius:1.5}`；任意区间或剪前拼缝抽音画 MP4（0.04–30s，省 `id` 取最新导出，`width` 240–960）用 `{op:"seam",id?,start,end}` 或 `{op:"seam",id?,ranges:[{start,end},...]}`（附 `preview` 与 `joins`）。
    - **单张联系表**：`{op:"contact_sheet",id?,mode?:"overview"|"overlay_seams"|"clip_seams"|"custom"|"mobile_readability",times?,count?,columns?,tileWidth?,seamSpread?}`。默认最新导出。overlay_seams 附切点、空档与 continuity。手机模式默认 360px 三列，可传 deliveryProfile、showSafeArea:false。
    - **混音诊断**：`{op:"mix_audit",id?,compareId?,speechWindow?,pauseWindow?}`。省略 `id` 测原声与 BGM 的 LUFS 平衡及 `recommendedVolumeRange`；传 `id` 测整片 LUFS/真峰值/说话段与停顿段电平；同传 `compareId` 输出两版 `delta`。
6. **局部修复**。用 `{op:"repair",clip:1}` 生成修复前、后两版完整试片，默认降噪锐化并对有声片段降噪。用 read 查 job.results，取前后两版编号。相同请求可复用。只 adopt 选定版本，保留原片。直接修改用 patch 中的 `{op:"set",clip:1,fx:{enhance:true}}`，fx:null 清除本段处理。显式 fx 替换该段的整组处理。
    - `{op:"repair",clip:2,fx:{stabilize:true,enhance:true,match:参考素材编号,amount:0.5}}` 防抖、降噪锐化，按另一段视频或图片的采样颜色调整。amount 为 0–1，默认 0.65。
    - `fx:{voice:"dialogue",denoise:true}` 从双声道提取对白并降噪。center 取中置，side 取侧声，非双声道只能用 denoise。分离可能残留伴奏或丢失人声，试听后再决定。
    - `fx:{follow:{x:0.2,y:0.3,w:0.2,h:0.25}}` 从片段起始画面跟随框内目标，repair 自动使用 crop。patch 需同时设 fit:"crop"。先设置目标画幅。10 秒内的单主体视频可在 follow 框内加 `steady:true`，主体在安全区内时保持取景，避免追随小幅晃动。框放不下时调整画幅或重新框选。
    - `fx:{mask:{x:0.2,y:0.3,w:0.2,h:0.25,mode:"blur",track:true}}` 矩形选区处理。可改 brighten 提亮或 desaturate 去色。坐标相对原画面，左上为零，宽高至少 8 像素。track 默认关闭。跟踪要求 10 秒内的视频，不能叠加防抖。跟丢时缩短范围或重新框选。移动、裁剪或分割后复核新起始帧和边界。遮罩不保证全程覆盖。
7. **参考片只学剪法**。纯剪辑和短剧均可用 `compose_episode(action="edit",projectId,episode,cutPlan={op:"reference",path:"本机绝对路径"})`。分享链接须先下载，超过 10 分钟先截段。
    - reference 里 cuts 为硬切，rhythm 为镜数、时长中位数与长短镜。sound.hits 为声音突起，sound.againstCuts 的 gap 为正表示声先画后。order 给出先后，notSeen 列出测量局限。
    - `cutTiming:"pts-us"` 按帧时间向下取微秒，定位保留完整秒数。旧记录加 path 和 `refresh:true` 重测并保留观察。`cutCandidates` 最多 12 处疑似跳切，不计入镜数或蓝图。有空位时 frames 附首处前后帧，核对快速动作与遮挡。
    - 看过 frames 再判断反应、揭示、声音及用意。`{op:"reference",id,observations:[{at:1.4,kind:"reaction",note:"人物回头"}]}` 整份替换观察。kind 可用 sound、reaction、reveal、cut、hold、intent、other。
    - `{op:"reference",id}` 离线读回，省略 id 列出全部。原片与抽帧禁止入库、挂镜头。以本剧要求为准，`material.videos` 为 0 表示暂无可用原片。用户改为直接剪此片时才用 `{op:"reference",id,release:true}` 解除登记再 import。
8. **纯剪辑荧光逐词字幕与要点弹卡**。在 `patch` 的 `settings` 中可设 `captionStyle:{preset:"neon_highlight"|"box_pop"|"clean_karaoke"|"minimal_bar", position?, accentColor?, maxCharsPerLine?, emphasisWords?}`（设为 `null` 恢复静态字幕）和 `callouts:[{start,end,kind,title,body?,items?,anchor?,theme?}]`（成片秒数）。启用荧光字幕时会自动跳过传统 ASS 硬烧避免双字幕重叠。
9. **逐帧代码动效镜头与透明叠层（Web Motion）**。支持 8 套母版与离线沙箱 `custom_html`（`window.__obRender(t, meta)` 或 CSS `@keyframes`，支持 `assets` 多图注入，默认输出 5 帧 `checkSheet` 与运行时 `diagnostics`）。
    - 纯剪独立片/叠层：`{op:"motion",action:"add"|"update"|"remove"|"batch_update",placement:"clip"|"overlay",template,title,assets?,start?,end?,duration?,to?}`（`update`/`batch_update` 仅改 `start`/`end`/`duration` 且不拉长时直接复用原 `.mov` 零重渲；`batch_update` 后台批改单次提交；合成自动按 `start` 排序并克隆尾帧防黑闪）。
    - 短剧单镜与透明叠层：分镜标 `code_template="motion"` 由制作单免费派发；单镜调 `attach_media(use="video"|"motion_overlay",projectId,episode,shot,webMotion:{template?,title?,assets?,html?,start?,duration?,mode?,basedOnMediaId?})`。源码自动落盘，可用 `get_media(scope="shot",includeMotionSource=true)` 读回并用 `basedOnMediaId` 微调；`motion_overlay` 合成时自动叠在镜头上。
10. **参考片节奏蓝图（Blueprint.md）与本地蓝图库**（纯剪辑与短剧通用，通过 `cutPlan={op:"blueprint",…}`）。蓝图只存抽象时长、段落角色、声画落点与动效槽位，不含原片画面。
    - `{op:"blueprint",action:"list",category?:"launch"|"oral"|"trailer"|"qa"|"recap"|"custom"}` 列出内置 5 套母版、全局用户库（`~/.openbacklot/library/blueprints`）和本作品快照。`{op:"blueprint",action:"read",id}` 读回完整结构与 Markdown。
    - `{op:"blueprint",action:"from_reference",referenceId,id?,name?,save?:false,scope?:"project"|"library"}` 把已登记参考片的切点与声画观察转成蓝图草案；Agent 结合抽帧补全 role/carrier/template 后用 `{op:"blueprint",action:"save",scope:"project"|"library",markdown|blueprint}` 校验保存。
    - `{op:"blueprint",action:"apply",id,bindings?:{槽位名:素材ID或文案对象}}`：纯剪辑项目自动生成带实拍/动效镜/占位卡、荧光字幕与弹卡的时间线骨架（一次原子提交，可撤销）；短剧/口播项目保存作品快照并返回 `storyboardConstraints` 与 `oralPreset`。
