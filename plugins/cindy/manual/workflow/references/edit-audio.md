# 单独剪音频

使用 `manage_project(action="audio_edit", path=输出绝对路径, options={...})`，无需作品。输入也用绝对路径。可先传 `options.dryRun=true` 核对时长，正式导出时移除。支持 MP3、WAV、FLAC、M4A、AAC，转为 48 kHz 双声道，不能覆盖任何输入，验证后会替换同名成品。

- 单文件用 `options.src`，可加 `trim:[起,止]`、`cuts:[[起,止]]`（都是原录音秒数）、`speed`（0.25–4 倍，保持音高）。只转码时传 src 即可。
- 拼接用 `options.splice:[{src,start,end}]`。多段混音用 `options.clips:[{src,trim,speed,audio}]`，可加 `options.audio.bgm:{src,volume,from,ducking,fadeIn,fadeOut}` 循环配乐及 `options.sfx:[{src,at,volume}]` 定时叠音。主轨决定成品长度。
- `options.audio` 可设 `denoise:true`、`volume`（0–4，1 为原音量）、`fadeIn` 和 `fadeOut`（秒），作用于整段成品。片段的 audio 也接受这四项。
