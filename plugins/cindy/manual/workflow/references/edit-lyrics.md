# 智能歌词卡点

用 `compose_episode(action="edit",episode=1,projectId,revision,cutPlan)`。以下示例为 cutPlan，时间单位为秒。

在纯剪辑项目导入歌曲或带声音的视频，使用 compose_episode 的 action=edit、episode=1、projectId 和当前 revision。切换动效不重做识别。

用户要保留背景原速且允许上下分屏时，传 `cutPlan:{op:"lyrics",action:"auto",audio:素材编号,layerOnly:true}`。不要同时传 preserveMotion、其他背景、画幅或覆盖区域。支持 96 秒内、有稳定深色描边的黄白色原歌词。按 job.results 在 outputs 找到 lyrics.style=layer。layer.extracted 是通过像素面积检查的帧数，不能当作逐词准确率。核对漏字、重影、图标误提取、间奏和片尾。layout=panels。按原速重排歌词上下区域，原片中部会被裁去，画面不做模糊填充。匹配不足时保留时间轴，不擅自改为整幅变速。

用户要求清晰卡点、消除模糊区域或保留原动效时，使用 `cutPlan:{op:"lyrics",action:"auto",audio:素材编号,preserveMotion:true}`。仅支持 96 秒内的有声视频，保持原画幅和原音轨，不传其他背景、画幅或覆盖区。按 job.results 找到 outputs 的 lyrics.style=original。anchors 是画面入场点 source 到人声 target 的秒数映射，未命中的词随相邻画面调整。说明整幅画面会分段变速，前奏和长间奏用不同时间的清晰画面进行上下分屏，以实际音轨波形分隔。layout=gap-panels。匹配不足时不改用新样式，已有时间轴可继续使用。

自动听写初稿会结合本机多帧画面校正部分英文连读拼写。corrections 为校正组数，read 的 heard 为原听写，picture 为画面证据。校正后仍需核对。用户提供的歌词和手动改词不被覆盖。

用户只给视频并要求跟唱词出特效时，直接传 `cutPlan:{op:"lyrics",action:"auto",audio:素材编号}`。仅一份有声素材可省略 audio。无需先索要歌词、创建分镜或调用生成模型。OB 默认以原视频为背景并选择相近画幅。可指定 id 复用同一素材时间轴，或传 text 提供歌词。省略两者时优先使用同源已校时或逐词 LRC 的时间轴，否则在本机识别。只要初稿时用 analyze 省略 text。自动初稿 draft=true，可通过 correct 的 changes 传 {index,text} 单独改字，保留词间空格。

用 `{op:"read",jobId:job.id,waitMs:5000}` 查询后台任务，按 job.results 在 outputs 找到本次导出，重复请求可能指向早先的成片。核对歌词和原声，明确说明待核对数量。auto 默认 cover="auto"，render 默认 "off"。cover="auto" 用本机 Tesseract 抽查原词，仅在多帧匹配时用实色歌词条遮挡。scan 为 uncertain 或 unavailable 时不自动遮挡。可传 cover:{center:0.55,height:0.18} 按成片高度比例指定中心和高度，或传 "off"。检查人物遮挡和片尾按钮，避免承诺去字还原背景。

1. 传 `cutPlan:{op:"lyrics",action:"analyze",audio:素材编号,text:歌词全文,language:"zh",separate:true}`。支持纯文本、普通 LRC 和逐词 LRC，例如 `[00:00.50]<00:00.50>春<00:01.20>风<00:02.30>`。纯文本走本机 Whisper。separate 仅对识别音轨降低重复伴奏；可选 zh、en、auto。
2. job 运行时用 `{op:"read",jobId:job.id,waitMs:5000}` 查询。完成后用 `{op:"lyrics",action:"read",id:时间轴编号,offset:0,count:100}` 读取，省略 id 默认最近一组。review=true 的拆分词或估计时间需试听，不能视为实测。普通 LRC 缺少可识别词时会估时。
3. `{op:"lyrics",action:"correct",id,token,changes:[{index:0,start:0.5,end:1.2}]}` 按秒批量校时，index 从 0 起。重对齐会替换该组手调结果，仅明确需要时用 analyze 加 realign:true 和原 token。
4. `{op:"lyrics",action:"render",id,token,style:"pop",ratio:"9:16"}` 使用最新 token，可选 background 为本项目图片或视频编号。style 支持 pop、zoom、fade、color、jump、karaoke。画幅支持 9:16、16:9、1:1。job.results 对应 outputs 中已烧入动效的原曲 MP4，复用时直接取 lyrics.output。
