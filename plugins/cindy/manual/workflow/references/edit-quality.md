# 技术检测、修复与参考片

用 `compose_episode(action="edit",episode=1,projectId,revision,cutPlan)`。以下示例为 cutPlan，时间单位为秒。

1. **批量技术检查**。传 `{op:"qc",ids:[素材编号,导出编号]}`，一次 1–12 份视频、音频或导出文件，单份也可用 id。看 qc.items 中每项的 error、video、audio、intervals。audio=null 表示无音轨，响度未测得时不填零。按秒列出黑场、静帧、静音，默认每项 8 段。有 nextOffset 时用该项 id 和 offset 续取，count 最大 40。导出区间有剪辑记录时附上最多 3 段来源。检查不会删段或改版本。
2. **并排取帧**。用 `{op:"pair",id:左版,compareId:右版,times:[0.2,1],offsetSeconds:0.3}`。可混用视频素材和导出编号。右侧取左侧时间加偏移秒数，可为负。times 取重叠区内 1–6 个左侧秒数，省略则在重叠区前、中、后取样。看 pair.preview 指向的本机图片，按 rows 核对实际取帧时间。动作连贯性仍需播放核实。
    - 两版录下相同原声时，传 `{op:"pair",id,compareId,sync:true}`，省略 offsetSeconds。取最多 60 秒共同录音，查找 ±15 秒内的固定偏移。sync.checked 是左侧核对范围。多段不一致、静音或重复节拍会返回 uncertain，此时手选共同事件定位。不会自动裁片。
3. **查原片**。用 `{op:"trace",id:导出编号,start:2,end:4}`，也可用 at 替换起止时间查播放头前后各半秒。不传 id 查当前时间线。parts 按片段列出成片区间、原片编号、变速换算后的原片秒数和配图。offset、count 可翻页。候选按试剪时的剪辑记录查，旧记录缺失时不猜测。
4. **长片与批量后台检查**。用 `{op:"batch_qc",ids:[a,b]}`，省略 ids 检查项目中的视频、音频和导出文件。每批最多 500 份。用 `{op:"batch_status",offset:0,count:12}` 查看进度、失败数和每份的区间数，按 nextOffset 翻页，每页最多 50 份。详细时间点用qc 查询。运行中按 job.id 取消，重开项目后按 `{op:"batch_qc",resumeId:qcBatch.id}` 接续中断、失败或取消的批次。保留最近一批的续查记录。长片每 120 秒保存一次区间检测结果，复查文件完整性，整轨响度仍按完整文件测量。
5. **切点联看与单张验收联系表**。片段音画切点联看用 `{op:"seam",id:导出编号,clip:1,radius:1.5}`，clip 从 1 开始，表示切点左侧的片段。两侧各取 0.1–6 秒，默认各 1.5 秒。seam.preview 是本机带实际混音的 MP4，cutInPreview 是短片内的切点秒数，parts 来自该版剪辑记录。工作台可选中试片或成片，展开「技术检查与版本对照」后点「连看切点」。
    - **全片/切点单张联系表**：用 `{op:"contact_sheet",id?:导出或视频编号,mode?:"overview"|"overlay_seams"|"clip_seams"|"custom",times?,count?,columns?,tileWidth?,seamSpread?}`（省略 `id` 默认取最新导出）。`overview` 均匀取样一图总览全片；`overlay_seams` 自动抽取全部透明动效层首尾、段间切点及空档并附带 `continuity` 连续性分析（可配 `seamSpread:0.04` 前后三帧连看防闪黑）。无需手写 FFmpeg `tile` 脚本。
    - **人声与配乐混音诊断**：用 `{op:"mix_audit",id?,compareId?,speechWindow?,pauseWindow?}`。不传 `id` 时测算当前方案主轨原声与 BGM 素材的 LUFS 差值，给出适配 `ducking` 模式的 `recommendedVolumeRange`；传 `id` 实测成片整片 LUFS、真峰值及说话段/停顿段电平；同传 `compareId` 直接输出两版在说话段、停顿段（反映 BGM 变化）与真峰值的 dB 差值 `delta`。
6. **局部修复**。用 `{op:"repair",clip:1}` 生成修复前、后两版完整试片，默认降噪锐化并对有声片段降噪。用 read 查 job.results，依次是前后两版编号。完全相同的请求可复用。只将选定的修复后版本交给 adopt。原始素材不变。直接确定要修改时间线时可用 patch 中的 `{op:"set",clip:1,fx:{enhance:true}}`，fx:null 清除本段处理。显式 fx 替换该段的整组处理。
    - `{op:"repair",clip:2,fx:{stabilize:true,enhance:true,match:参考素材编号,amount:0.5}}` 防抖、降噪锐化，按另一段视频或图片的采样颜色调整。amount 为 0–1，默认 0.65。
    - `fx:{voice:"dialogue",denoise:true}` 从双声道提取对白并降噪。center 取中置，side 取侧声，非双声道只能用 denoise。分离可能残留伴奏或丢失人声，试听后再决定。
    - `fx:{follow:{x:0.2,y:0.3,w:0.2,h:0.25}}` 从片段起始画面跟随框内目标，repair 自动使用 crop。patch 需同时设 fit:"crop"。先设置目标画幅。
    - `fx:{mask:{x:0.2,y:0.3,w:0.2,h:0.25,mode:"blur",track:true}}` 矩形选区处理。可改 brighten 提亮或 desaturate 去色。坐标相对原画面，左上为零，宽高至少 8 像素。track 默认关闭。跟踪要求 10 秒内的视频，不能叠加防抖。跟丢时缩短范围或重新框选。移动、裁剪或分割后复核新起始帧和边界。遮罩不保证全程覆盖。
7. **参考片只学剪法**。用户说“参照这条的剪法、节奏、悬念”时，用 `{op:"reference",path:"本机绝对路径"}` 登记，不要 import；用户说“直接剪这条视频”才走 import。回执的 reference 里：cuts 是切点，rhythm 是镜头数、间隔中位数和最长最短的一镜，sound.hits 是声音明显出现的时间，sound.againstCuts 的 gap 为正表示先听到声音、过了这么久才切，order 按时间列出这些事件，notSeen 写明没看到的部分（没有音轨、只有封面、没有硬切）。
    - 时间码是本机量的。第一次人物反应、第一次揭示、每处声音是什么、这样剪的用意，要按 frames 给出的画面自己看过再判断，用 `{op:"reference",id,observations:[{at:1.4,kind:"reaction",note:"人物回头"}]}` 整份记下。kind 可用 sound、reaction、reveal、cut、hold、intent、other。
    - 参考片和抽出的画面进不了素材库，也挂不到短剧镜头上；成片只用本作品自己的素材，参考片与本剧要求冲突时服从本剧。`material.videos` 为 0 表示本作品还没有可用原片。
    - `{op:"reference",id}` 读回已存的观察，原文件不在或断网时也能用；省略 path 和 id 列出全部。分享链接不会联网读取，先让用户下载到本机；超过 10 分钟的片子先截取要学的一段。用户改主意要直接剪它时，用 `{op:"reference",id,release:true}` 取消登记后再 import。
    - 这一条在短剧作品里同样可用：`compose_episode(action="edit",projectId,episode,cutPlan={op:"reference",…})`，其他剪辑操作仍只限纯剪辑项目。
8. **纯剪辑荧光逐词字幕与要点弹卡**。在 `patch` 的 `settings` 中可设 `captionStyle:{preset:"neon_highlight"|"box_pop"|"clean_karaoke"|"minimal_bar", position?, accentColor?, maxCharsPerLine?, emphasisWords?}`（设为 `null` 恢复静态字幕）和 `callouts:[{start,end,kind,title,body?,items?,anchor?,theme?}]`（成片秒数）。启用荧光字幕时会自动跳过传统 ASS 硬烧避免双字幕重叠。
9. **逐帧代码动效镜头与透明叠层（Web Motion）**。支持 8 套母版与离线沙箱 `custom_html`（`window.__obRender(t, meta)` 或 CSS `@keyframes`，支持 `assets` 多图注入，默认输出 5 帧 `checkSheet` 与运行时 `diagnostics`）。
    - 纯剪独立片/叠层：`{op:"motion",action:"add"|"update"|"remove"|"batch_update",placement:"clip"|"overlay",template,title,assets?,start?,end?,duration?,to?}`（`update` 支持局部覆盖原参；多段叠层统一改尺寸/帧率/源码用 `action:"batch_update"`，支持 `items` 或 `ids? + patch? + replacements:[{find,replace}]`，走后台任务防超时并单次原子提交可撤销；合成引擎会自动按 `start` 排序并对无缝衔接的动效层克隆尾帧防单帧黑闪）。
    - 短剧单镜与透明叠层：分镜标 `code_template="motion"` 由制作单免费派发；单镜调 `attach_media(use="video"|"motion_overlay",projectId,episode,shot,webMotion:{template?,title?,assets?,html?,start?,duration?,mode?,basedOnMediaId?})`。源码自动落盘，可用 `get_media(scope="shot",includeMotionSource=true)` 读回并用 `basedOnMediaId` 微调；`motion_overlay` 合成时自动叠在镜头上。
10. **参考片节奏蓝图（Blueprint.md）与本地蓝图库**（纯剪辑与短剧通用，通过 `cutPlan={op:"blueprint",…}`）。蓝图只存抽象时长、段落角色、声画落点与动效槽位，不含原片画面。
    - `{op:"blueprint",action:"list",category?:"launch"|"oral"|"trailer"|"qa"|"recap"|"custom"}` 列出内置 5 套母版、全局用户库（`~/.openbacklot/library/blueprints`）和本作品快照。`{op:"blueprint",action:"read",id}` 读回完整结构与 Markdown。
    - `{op:"blueprint",action:"from_reference",referenceId,id?,name?,save?:false,scope?:"project"|"library"}` 把已登记参考片的切点与声画观察转成蓝图草案；Agent 结合抽帧补全 role/carrier/template 后用 `{op:"blueprint",action:"save",scope:"project"|"library",markdown|blueprint}` 校验保存。
    - `{op:"blueprint",action:"apply",id,bindings?:{槽位名:素材ID或文案对象}}`：纯剪辑项目自动生成带实拍/动效镜/占位卡、荧光字幕与弹卡的时间线骨架（一次原子提交，可撤销）；短剧/口播项目保存作品快照并返回 `storyboardConstraints` 与 `oralPreset`。
