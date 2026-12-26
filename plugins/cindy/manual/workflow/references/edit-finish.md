# 配乐适配、绿幕抠像与发布包

用 `compose_episode(action="edit",episode=1,projectId,revision,cutPlan)`。以下示例为 cutPlan，时间单位为秒。三项都在本机完成，不联网、不调用模型。

## 配乐贴合成片时长

默认从 0 秒放，放完从头循环。前奏太长、音乐比片子短、或想让原曲结尾落在片尾时，先量再改。

1. `{op:"music"}` 量当前启用的配乐，`{op:"music",id:"音频编号"}` 可在启用前先看另一首。只读，不改时间线。
    - quietIntro 是开头几乎听不见的秒数（第一声落在那一秒里时精确到 0.1 秒，建议的入点贴着起音并保留弱起），loudest 是与成片等长的最响一段的起点，needsLoop 和 shortfall 表示够不够长、差多少。
    - beat 给出速度和小节数。beat.unavailable 表示量不出可靠的小节线，只能普通循环。
    - suggest 是建议的 musicStart 和 musicFit，reason 写明依据。plan.segments 是按顺序播放的音乐区间，plan.joins 是接点在成片里的秒数，plan.notes 写明退回或挪动。可加 `start`、`fit` 预排别的方案，例如 `{op:"music",start:8,fit:"ending"}`。
2. 确定后用 `{op:"patch",changes:[{op:"settings",musicStart:2,musicFit:"bars"}]}` 写入，可撤销。
    - `loop` 从入点顺着放，不够再回到入点。`bars` 在小节线上循环，接点有很短的交叉淡化，并比小节线提前不到 0.1 秒，让小节头的重音完整保留，渐弱的结尾小节不进循环；原曲有收尾时结束和弦那一小节也不进循环，plan.notes 会写明。`ending` 跳过中间几小节，让原曲结尾落在片尾，为对齐小节线入点最多挪一小节。
    - 音乐够长时 bars 等同 loop。音乐比成片短时 ending 按 bars 处理，结尾淡出。量不出小节线时都退回 loop。实际采用的方式和接点记在导出版本的 music 里。
    - 入点落在第一声之前时，混音不再做长淡入，第一拍保持原样；从曲子中间进仍有短淡入。
    - 换一首音乐后入点和方式回到默认。musicStart 须早于音乐结束前 1 秒。
3. 建议只依据响度和节拍。副歌位置、歌词是否被切断、接点听感要试播 plan.joins 附近再决定。有人声的歌慎用 bars 和 ending。
4. 配乐节奏/音色微调与切点音效打点（同样全本机完成，不联网）：
    - 在 `settings` 中可追加 `musicSpeed`（0.75–1.25，如 `1.08` 动感微提速）和 `musicTone`（`none`、`bass_boost` 重低音、`club_punch` 动感鼓感、`warm_lofi` 复古暖调）；换曲时自动复位。
    - 可设置 `sfxCues`（最多 60 条，设 `null` 清除），按成片秒数叠加本机 48 kHz 立体声转场/情绪音效：`boom`（低频重击）、`riser`（上升扫频）、`whoosh`（转场破空）、`hit`（卡点重音）、`pop`（弹卡提示）、`drop`（卡点切入），例：
      `{"op":"patch","changes":[{"op":"settings","musicSpeed":1.08,"musicTone":"club_punch","sfxCues":[{"kind":"riser","at":1.2,"duration":1.0},{"kind":"boom","at":2.2,"volume":0.6}]}]}`
    - 若作品 `00-音乐/采样包/` 放有同名 CC0 WAV 文件（如 `boom.wav`、`whoosh.wav`），会自动替换为该采样。

## 绿幕、蓝幕抠像

1. 先查能不能抠：`{op:"key",clip:1}` 查时间线片段，或 `{op:"key",id:"素材编号",start:0,end:4}` 查原片区间。只读。
    - usable 为 false 时看 reason，不要硬抠。coverage 是幕布占画面的比例，edge 是画面四边被幕布覆盖的比例。
    - warnings 如实列出风险：主体里有接近幕布的颜色、幕布明暗不匀、幕布没铺到画面边。
    - preview 是本机对照图，左边原画，右边抠像后。没给背景时垫洋红底，残留的幕布色和抠穿的洞都显眼。可加 `background:"素材编号"` 或 `backdrop:"#101820"` 直接看合成效果，加 `at` 换一帧，加 `color`、`similarity`、`blend` 试别的参数。
    - 主体穿黄色、青色时去溢色会让颜色偏移，加 `despill:false` 再看一次。
2. 确认后写到片段上，必须选一个背景：
    ```json
    {"op":"patch","changes":[{"op":"set","clip":1,"fx":{"key":{"color":"#1eb43c","similarity":0.08,"blend":0.03,"background":"背景素材编号"}}}]}
    ```
    - background 用本作品里的另一份视频或图片，铺满画面，视频比片段短时循环，不带声音。纯色用 `backdrop:"#RRGGBB"`。color 也可写 green 或 blue。
    - 显式 fx 替换该段的整组处理，要保留防抖、降噪等就一起写上。`fx:null` 清除。原片不变。
    - 前景按片段的 fit 摆放：默认完整显示并居中，crop 裁切填满。不能与主体跟随、局部遮罩、虚化铺底同用，换画层不支持抠像。
3. 判断只看 5 个采样帧。头发丝、半透明物件、运动模糊和中途入画的人要试播整段确认。

## 发布包

把一个正式导出的版本整理成一个文件夹，方便用户自己上传。OB 不上传，也不联网。

```json
{"op":"bundle","title":"末班车 预告","description":"雨夜的终点站。","tags":["短剧","悬疑"],"chapters":[{"at":0,"title":"到站"},{"at":12,"title":"车票"},{"at":24,"title":"明天"}],"coverAt":3.2,"profile":"preview-internal"}
```

- 只有 title 必填。省略 id 时取当前时间线最近一次正式导出，没有就先用 render 加 mode=final。试播和候选不能打包。
- 文件夹在作品目录的 `剪辑/发布包/标题-V修订号/`：成片.mp4、字幕.srt（按该版自己的剪辑记录换算，没有字幕则不生成）、章节.txt、说明.txt（标题、说明、章节、标签，可直接粘贴）、封面.png（coverAt 处的画面，默认片长三分之一处）、发布信息.json。
- chapters 的 at 是成片秒数，按时间排列。第一条不在 0 秒、少于 3 条、或有一章短于 10 秒时 notes 会提醒，不拦。章节内容由你看片后定，OB 不代写。
- 有明确交付目标时，bundle 可加 `delivery:{width:1080,height:1920,fps:30,duration:30,maxMB:20}`，前四项必填，时长单位为秒。可选 maxSeconds、maxMB（百万字节）、lufs、maxTruePeakDb。单独核对 check.delivery 和 check.deliveryChecks，unmeasured 表示未测得。
- profile 是核对用的规格，可选 preview-internal、cn-microdrama-vertical、global-vertical-ott、broadcast-ebu-r128。check.verdict 是结论，check.failed 逐项列出未过或没量出来的项、实测值和修法。核对不通过也会生成发布包，由用户决定是否返工。
- 同名重做只替换上面这几个文件，文件夹里用户另放的文件不动。打包不改时间线和导出记录。长片要完整解码一遍，需等待。

## 版本回收站

在 Studio「版本」里可单个或批量移到回收站。用 `{op:"read"}` 查看 `outputs` 与 `trashedOutputs`，核对作品及具体版本后传 `{op:"trash_outputs",ids:[导出编号]}` 或 `{op:"restore_outputs",ids:[导出编号]}`。文件保留，时间线修订号不变。

## 换成原片

素材是压缩过的转存版，而用户有同一次录制的原始文件时，不要重剪。用 `{op:"relink",id:时间线上的素材编号,source:"原片的本机绝对路径"}`，视频换视频、图片换图片。

- 视频先用原声核对头、中、尾，确认是同一次录制，并算出原片比现有素材多出的开头。通过后，所有片段、换画、叠加层和背景一次改绑到新文件，剪辑点、字幕和动效保留。旧文件留在素材库，可 undo。
- 返回的 relink.state 为 applied 时已完成。relink.from 和 relink.to 列出两份文件的分辨率和码率，warnings 提示画幅比例不同等需要核对的地方。已有导出仍是旧画面，用 render 重新导出，再用 pair 对照新旧两版的接点。
- state 为 uncertain 时时间线没有改动，新文件已放进素材库。先用 `{op:"pair",id,compareId:relink.to.id}` 对照画面。确认是同一次录制后，用 `{op:"relink",id,withId:relink.to.id,offsetSeconds:秒数}` 完成，秒数为新文件比旧文件晚多少。不是同一次录制就不要替换。
- 新文件缺少某段用到的内容时返回 CONFLICT 并指出是第几段，不改动作品。
