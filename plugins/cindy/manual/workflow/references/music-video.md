# 拍 MV：先分析歌曲，再按歌设计镜头

1. `manage_project(action="analyze_song", projectId, path=<歌曲文件>, lyrics=<LRC 或纯文本歌词>, episode?)`：本机离线分析，返回 BPM、逐拍秒数、小节、段落（前奏/主歌/副歌候选等，带置信度）、能量突升与骤降、人声进入、句间空隙和歌词时间线，并在作品 `00-音乐/` 生成「节拍核对」音轨（强拍高音、其余拍低音）。
   - 歌词优先要 LRC（自带时间，最可靠）；只有纯文本时，本机装了 Whisper 会逐字对齐，没装则标“未打轴”。
   - 标 ⚠/`needsReview` 的歌词、置信度低的速度或强拍：先让用户听核对音轨确认，再用 `mode="correct_lyrics", options={lines:[{index,text?,start?,end?}]}` 回写，或用 `options={tempoHint}` 重新分析。不要把关键剧情动作押在未核对的句子上。
2. `get_writing_guide(kind="storyboard", episode)` 会自动附带 `musicTimeline`；按歌写分镜，每镜 `duration` 可用小数，按拍长整数倍设计更容易卡点。段落入口适合揭示和换景，句间空隙适合反应镜和动作镜；要错拍或跨拍长镜时在 camera_reason 写明。
3. `mode="check_cuts", episode`（读该集最新分镜）或 `options={shots:[{duration}]}`：逐个切点报告离最近拍点/强拍多远、切点是否落在歌词句中、各段入口有没有切点，以及建议镜长。切点不必全部卡拍，由设计取舍。
4. 预览：`compose_episode(mode="preview", bgm=<歌曲路径>, bgmVolume=1)`；配乐就是已分析的歌曲时，合成不做张力包络压低。先用静帧配原曲看一遍再出正式视频。
5. 逐字对口型演唱与音源分离不在本工具范围内，取决于所接的视频模型。
