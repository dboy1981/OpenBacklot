# 按分镜本地配乐

用户要原创背景音乐、按动作卡点或换曲时，调用 `compose_episode`，传入 `projectId`、`episode`、`action="score"` 和下面的 `score` 对象。作曲在本机合成 48 kHz 立体声纯音乐，不调用付费生成，不触碰视频订单、审批或已有歌词时间线。

1. `{"mode":"get"}` 读取本集建议、历史版本和当前 `selectedId`。按已采纳分镜、剪辑顺序与入出点估算时长，优先采用分镜写明的 BPM。尚无分镜时默认 15 秒。
2. `{"mode":"generate","style":"auto"}` 生成试听。可选 `funk`、`lofi`、`suspense`、`cinematic` 或 `electronic`，也可指定 `bpm`（50–200）、`duration`（1–600 秒）、`seed`（1–2147483647）。同一生成请求重送沿用外层 `operationId`，换一版用新值。把返回的 `item.file` 作为音频供试听。新曲保存在本集目录 `00-音乐/本地配乐/E###/`，试听不改变合成设置。
3. 用户要实际配入本集时，用 `{"mode":"select","id":"新版本的 id","expectedSelectedId":null,"volume":0.8}`。把 `expectedSelectedId` 换成上次读到的选曲 ID，未选时传 null。设 `id=null` 可取消，设同一 ID 可调音量（0.02–1）。收到冲突时先重新读取。
4. 预览、试剪和正式合成会使用本集选择。时间轴多轨配乐优先，其次为本次显式 bgm、本集已选版本、项目默认曲。若 `trackConflict` 为真，先说明时间轴音乐优先，保留原轨。若 `stale` 为真，提示分镜或剪辑时序已变，旧选曲依然保留。合成短于音乐时截取，长于音乐时循环。
5. 工作台「成片 → 本地配乐」也可试听、换版、下载 WAV 或 MP3（接口返回 `mp3Url`，即 `url?format=mp3`，本机按需转码缓存）、应用或取消。已有视频不会被覆盖，按用户要求再次合成即可。
6. 如需自定义鼓组或转场音色，可在作品目录放置无版权（CC0）WAV 单音至 `00-音乐/采样包/`（文件名对应 `kick.wav`、`snare.wav`、`hat.wav`、`open.wav`、`boom.wav`、`riser.wav`、`whoosh.wav`、`hit.wav`、`pop.wav`、`drop.wav`），本机配乐与转场音效会自动加载替换。
7. 用户已有现成配乐或音效时，先用 `get_media(projectId, scope="library", query?)` 只读查看跨作品的全局资源库；`query` 填分类名（`bgm`、`sfx`、`voice`、`reference`、`style` 等）按分类筛选，填其他文字按名称和标签搜索。返回条目 `id`、名称、分类和标签，不含本机路径。配乐传 `compose_episode(bgm=<条目 id>)`；音效写入 `cutPlan` 的 `shots[].sfxCues[].sfx=<条目 id>`，`plan_cut` 也会按分镜 `sfx_cues` 的文字自动匹配音效名称和标签。库里没有合适条目时如实说明，再按上面步骤本机作曲。收藏、上传、挂载文件夹和导入到作品槽位由用户在工作台完成。
