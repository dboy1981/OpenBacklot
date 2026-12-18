# 自由剪辑中的宣传片、配乐与口播

已有时间线直接加旁白。没有作品时用 `manage_project(action="create",mode="edit",title="品牌片")`。以下均为 `compose_episode(action="edit",projectId,episode=1,revision,cutPlan)` 的 cutPlan。写入使用最新 revision。异步操作返回 job 后用 `{op:"read",jobId,waitMs:5000}` 查原任务，done 后沿用新 revision。可取消，失败时检查 job.error，不重复投递。

## 保留原片和音乐，增加独立旁白

- 文案自动分句用 `{op:"narration",action:"generate",text:"雨夜。她捡到一张车票。"}`。按标点和换行拆成最多 120 句，按字数分配片长。也可用 `subtitleId` 代替 text，跟随本作品内那份 SRT 文件的原始时间。
- 需要给音效留白时用 `{op:"narration",action:"generate",cues:[{start:1.8,end:3.8,text:"一个故事，怎么开场？"},{start:4.1,end:5.2,text:"一张车票。"},{start:5.8,end:7.4,text:"日期，却是明天。"}],volume:1,duckDb:8}`。时间单位为秒，窗口有序且不重叠。语速 speed 默认 1，可逐句覆盖。超长自动提速到 maxSpeed（默认 1.25，最高 2），仍放不下时按报错句号改文案或时间窗。最长 60 分钟，每句最多 500 字、总计 12000 字。
- 使用自录音频时先 `{op:"import",libraryOnly:true,sources:[本机文件绝对路径]}`，再给相应的 cue 加 assetId。只引用本作品内的音频，不接受 cue.path。仅入库也适用于截图、音乐或 SRT，不会改变正在播放的曲目、原字幕或画面顺序。
- `engine:"auto"` 优先使用已配置的本机 Kokoro，也可选 `system`（macOS 或 Windows）或 `kokoro`，voice 为系统音色名或 Kokoro 数字音色字符串。Kokoro 使用解压后的 sherpa-onnx 模型 kokoro-int8-multi-lang-v1_1，默认目录 `~/.openbacklot/models/kokoro-int8-multi-lang-v1_1`。可用 `OPENBACKLOT_KOKORO_DIR` 与 `OPENBACKLOT_KOKORO_PYTHON` 指定目录和已装 sherpa_onnx、soundfile 的解释器，默认复用本机主播工具环境。不会联网下载或把文案发到云端。
- `{op:"narration",action:"set",volume:0.95,duckDb:9,enabled:true}` 调节人声（0–2 倍）和背景声衰减（0–24 dB）。使用 `action:"remove"` 移除独立音轨。重新生成、移除和混音调整均可撤销。旁白按成片绝对时间定位，其他剪辑不会自动移动它。若剪短后末句超时，请重新生成或停用。
- 通过 `plan.narration` 取得 WAV 的 assetId、独立字幕的 subtitleId 和实际发声时间 cues。原有字幕选择保持不变。需要烧录旁白时显式 `{op:"patch",changes:[{op:"settings",subtitle:旁白字幕编号,subtitleMode:"fixed",burnCaptions:true}]}`。单轨试听与下载在 Studio 的「文稿 → 独立旁白」。时间轴监听跟随跳转和倍速，按旁白分句降低背景音量。精确混音用试播或正式导出检查。
- 正式导出完成后用 `{op:"bundle",title:"品牌片",id:正式导出编号,includeNarration:true}`，按该版本打包独立 WAV、SRT 和 TXT。默认发布包不含人声素材。

## 从分段动效到整片

- 通过 `{op:"motion",action:"frame",template:"custom_html",html,assets,aspectRatio:"landscape",at:1.5}` 渲染 PNG 封面，返回 motion.frame.path，不改时间线。也可以用 `{op:"motion",action:"frame",clip:2,at:0.5}` 取已有动效的源画面。纯剪正式动效默认 1080p，可指定 resolution 为 720p，预览仍用低分辨率。
- 同一份离线 HTML 可用 `{op:"motion",action:"sequence",template:"custom_html",html,assets,aspectRatio:"landscape",duration:40,cuts:[4,8,14,20,26,32,36]}` 一次生成并追加独立片段。最多 600 秒、99 个内部切点，间隔至少 1 秒，超过 30 秒的区间自动细分。按帧率对齐，全段成功才保存一次，失败不留半条时间线。已有源码也可单段用 action:"add"、basedOnAssetId、startSeconds 和 duration 复用。`window.__obRender(t,meta)` 的 t 是整片秒数，meta.localTime 是片段内秒数，window.__obAssets 提供素材。先取帧核对文字和画幅。
- 按当前时间线配乐用 `{op:"score",style:"electronic",bpm:120,seed:3,volume:0.35}`。支持 1–600 秒、50–200 BPM，可选 funk、lofi、suspense、cinematic、electronic。默认跟随切点，或传 cues 秒数数组。音乐入库并成为当前配乐，之前曲目保留。
- 打点用 `{op:"patch",changes:[{op:"settings",sfxCues:[{kind:"slate",at:1.5},{kind:"rain",at:3.56,duration:4},{kind:"bell",at:5.25},{kind:"punch",at:7.5},{kind:"keypress",at:20.25}]}]}`。这是整组替换，先读取已有音效。用 `{op:"render"}` 并在外层传 mode:"preview" 或 "final"。完成后以返回的导出编号检查 `{op:"qc",id}`。

## 文案直接编排品牌宣传片

在 Studio「专项 → 品牌宣传片」预览编排，或直接传入以下数据，无需自写渲染脚本。

```json
{"op":"promo","action":"plan","brand":"开放片场","slogan":"让灵感开拍","text":"一个故事，怎么开场？对比两个版本，挑出最好的镜头。让字幕跟上对白。开放片场，让灵感开拍。","look":"jade","ratio":"16:9","speak":true}
```

- plan 不修改作品，查看 promo.shots、cues、music、bpm、sfxCues。沿用参数改为 action:"generate"，读取原 job 到 done 后用 op:"render" 试播或正式导出。整片只写入一次时间线，失败或取消会清理新增素材。已有编排需明确 replace:true，锁定轨道须先解锁。
- 可先用 libraryOnly 导入图片，logoId 指定标志，images 是展示图编号数组，按顺序循环。中间句提到比较、版本或前后，且有两张图时，自动编排双图对比。内置镜头 brand_intro、brand_feature、brand_compare、brand_outro 也可单独用 op:"motion" 和 assets.primary、assets.secondary 制作。依赖 Chrome 或 Chromium。
- look 可选 jade、pulse、paper，分别搭配电影、电子和低保真配乐。支持 16:9、9:16、1:1。文案最多 40 句，每句最多 90 字，整片最多 5 分钟。默认本机旁白，也可指定 engine、voice。speak:false 保留字幕、音乐与音效，跳过配音。

## 给已有剪辑加智能字幕

Studio「文稿 → 智能字幕」选择已导入的 SRT 或旁白生成的字幕，应用后试播。也可通过 patch 的 settings 指定 subtitle、subtitleMode:"fixed"、burnCaptions:true 及下列 captionStyle。宣传片编排可直接传同样的 captionStyle。

```json
{"preset":"brand_gold","position":"auto","emphasisWords":["分镜","剪辑"],"avoid":[{"x":0.1,"y":0.75,"w":0.8,"h":0.25,"start":2,"end":6}]}
```

brand_gold、brand_ice、brand_paper 支持 accentColor 指定高亮色。优先选命中的手工关键词，其余句子按数字及分词自动选词，autoHighlight:false 可停用自动选词。auto 按每句期间的画面边缘密度和保护框选择位置，不做人脸或文字语义识别。保护框为 0–1 的相对坐标。也可固定 top、bottom、lower_third。以试播或正式成片的位置为准。
