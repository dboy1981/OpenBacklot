# 按分镜本地配乐

用户要原创背景音乐、按动作卡点或换曲时，调用 `compose_episode`，传入 `projectId`、`episode`、`action="score"` 和下面的 `score` 对象。作曲在本机合成 48 kHz 立体声纯音乐，不调用付费生成，不触碰视频订单、审批或已有歌词时间线。

1. `{"mode":"get"}` 读取本集建议、历史版本和当前 `selectedId`。按已采纳分镜、剪辑顺序与入出点估算时长，优先采用分镜写明的 BPM。尚无分镜时默认 15 秒。
2. `{"mode":"generate","style":"auto"}` 生成试听。可选 `funk`、`lofi`、`suspense`、`cinematic`、`electronic`、`guofeng`（古风：拨弦与笛声，五声音阶）、`piano`（抒情钢琴独奏，无鼓）或 `upbeat`（轻快流行节奏），也可指定 `bpm`（50–200）、`duration`（1–600 秒）、`seed`（1–2147483647）。同一生成请求重送沿用外层 `operationId`，换一版用新值。把返回的 `item.file` 作为音频供试听。新曲保存在本集目录 `00-音乐/本地配乐/E###/`，试听不改变合成设置。
3. 用户要实际配入本集时，用 `{"mode":"select","id":"新版本的 id","expectedSelectedId":null,"volume":0.8}`。把 `expectedSelectedId` 换成上次读到的选曲 ID，未选时传 null。设 `id=null` 可取消，设同一 ID 可调音量（0.02–1）。收到冲突时先重新读取。
4. 预览、试剪和正式合成会使用本集选择。时间轴多轨配乐优先，其次为本次显式 bgm、本集已选版本、项目默认曲。若 `trackConflict` 为真，先说明时间轴音乐优先，保留原轨。若 `stale` 为真，提示分镜或剪辑时序已变，旧选曲依然保留。合成短于音乐时截取，长于音乐时循环。
5. 工作台「成片 → 本地配乐」也可试听、换版、下载 WAV 或 MP3（接口返回 `mp3Url`，即 `url?format=mp3`，本机按需转码缓存）、应用或取消。已有视频不会被覆盖，按用户要求再次合成即可。
6. 如需自定义鼓组或转场音色，可在作品目录放置无版权（CC0）WAV 单音至 `00-音乐/采样包/`（文件名对应 `kick.wav`、`snare.wav`、`hat.wav`、`open.wav`、`boom.wav`、`riser.wav`、`whoosh.wav`、`hit.wav`、`pop.wav`、`drop.wav`），本机配乐与转场音效会自动加载替换。下文任何内置音效种类也能同名替换，例如放一个真实录音 `thunder.wav` 或 `heartbeat.wav`。
7. 需要现成配乐或音效时，先用 `get_media(projectId, scope="library", query?)` 只读查看跨作品的全局资源库，里面除用户自己的条目外还有下文的内置音效与配乐（`source="builtin"`）；`query` 填分类名（`bgm`、`sfx`、`voice`、`reference`、`style` 等）按分类筛选，填其他文字按名称和标签搜索。返回条目 `id`、名称、分类和标签，不含本机路径。配乐传 `compose_episode(bgm=<条目 id>)`；音效写入 `cutPlan` 的 `shots[].sfxCues[].sfx=<条目 id>`，`plan_cut` 也会按分镜 `sfx_cues` 的文字自动匹配音效名称和标签。库里没有合适条目时如实说明，再按上面步骤本机作曲。收藏、上传、挂载文件夹和导入到作品槽位由用户在工作台完成。

## 内置音效与配乐

资源库自带 49 个音效和 8 首配乐，全部在本机合成，首次试听或使用时生成，无需下载或安装，也不产生费用。它们是设计出来的声音，不是实录：脚步、关门、人群、车辆、枪声这类写实声音没有内置。分镜需要时如实告诉用户，请其提供录音并收藏进资源库，或在采样包里放同名 WAV。

| 用途 | 音效种类 |
| --- | --- |
| 转场与卡点 | `whoosh` `swish` `hit` `boom` `drop` `sub_drop` `riser` `reverse` `braam` `glitch` `tape_stop` `static` |
| 情绪 | `suspense_hit` `swell` `shimmer` `heartbeat` `drone` |
| 界面与手机 | `pop` `ding` `message` `success` `error` `click` `keypress` `typing` `shutter` `beep` `countdown` `clock` `phone_ring` `alarm` |
| 带货与游戏 | `cash` `coin` `level_up` `zap` |
| 搞笑 | `boing` `womp` `water_drop` |
| 环境 | `rain` `wind` `thunder` `hum` |
| 古装 | `gong` `guzheng` `war_drum` `blade` |
| 其他 | `slate` `punch` `bell` |

- 短剧分集：写入 `cutPlan` 的 `shots[].sfxCues[]`，如 `{"sfx":"builtin-sfx-thunder","offset":0.4,"volume":0.55}`。编号是 `builtin-sfx-` 加种类名，下划线换成连字符（`sub_drop` → `builtin-sfx-sub-drop`）。`volume` 填列表返回的建议音量，铺底类（风、雨、低鸣）远低于重音类。
- `plan_cut` 会按分镜 `sfx_cues` 里的声音名称自动配上，例如「雷声」「手机消息提示音」「拔剑出鞘」。用户自己的音效优先于内置合成音；雨声和风声已由环境音铺底，不会重复添加；没有对应声音的词（如「关门声」）不会硬配。
- 纯剪辑项目：直接把种类名写进 `{op:"patch",changes:[{op:"settings",sfxCues:[{kind:"countdown",at:0.5},{kind:"braam",at:4.3,duration:1.5}]}]}`，时长可调 0.15–6 秒，不写音量时用各自的默认值。

| 内置配乐 | 编号 | 速度 · 长度 | 适合 |
| --- | --- | --- | --- |
| 暗流 · 悬疑铺底 | `builtin-bgm-suspense` | 80 BPM · 48 秒 | 对峙、调查 |
| 疾驰 · 电子卡点 | `builtin-bgm-electronic` | 128 BPM · 60 秒 | 混剪、开箱、游戏 |
| 午后 · Lo-Fi | `builtin-bgm-lofi` | 78 BPM · 49 秒 | 日常、口播铺底 |
| 街角 · 放克律动 | `builtin-bgm-funk` | 108 BPM · 53 秒 | 探店、穿搭 |
| 远山 · 电影感 | `builtin-bgm-cinematic` | 92 BPM · 42 秒 | 开场、宣传片 |
| 青衫 · 古风 | `builtin-bgm-guofeng` | 80 BPM · 48 秒 | 古装短剧 |
| 旧信 · 抒情钢琴 | `builtin-bgm-piano` | 68 BPM · 56 秒 | 回忆、告别、和解 |
| 晴天 · 轻快 | `builtin-bgm-upbeat` | 118 BPM · 49 秒 | 带货、教程、vlog |

- 短剧分集传 `compose_episode(bgm="builtin-bgm-guofeng")`，或写进时间轴多轨 `bgmTracks[].bgm`。每首都是整小节，片长超过曲长时在拍点上循环。
- 这些是固定长度的现成曲目，适合快速铺底。要让音乐贴合本集片长、在切点落重音、并在对白处自动压低，用上面第 2 步按同一风格生成；纯剪辑项目用 `{op:"score",style:"guofeng"}`。
- 音效与配乐都只经过波形与响度测量，没有人耳试听把关。交付前提醒用户在资源库页或成片里听一遍，不合适就换一个或调音量。
