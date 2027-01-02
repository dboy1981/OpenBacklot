# 纯色背景换成另一个场景

用 `compose_episode(action="edit",episode=1,projectId,revision,cutPlan)`。以下示例为 cutPlan，时间单位为秒。

单人站在普通纯色背景前（摄影棚灰、米白等）时用 `backdrop`。绿幕、蓝幕见 `edit-finish.md`。全程在本机，保留地面影子和原声。

1. 看效果：`{op:"backdrop",id:"视频编号",background:"图片或视频编号",at:5}`，也可用 `clip:1` 代替 id。只读。preview 左边原画，右边新背景。usable 为 false 时看 reason，不要硬换。warnings 表示人物边缘有一部分接近原背景颜色。
2. 确认后加 `apply:true` 和 `waitMs:60000` 处理整段。1080p 大约一秒画面一秒多，超时按 job.id 用 read 续查，可用 cancel 取消。结果是新素材，编号在 job.results。时间线上用到这段的地方一起换上，入出点不变；没用到就放到末尾；`insert:false` 只入库。原片保留，可 undo。
3. `shadow`（0–1，默认 0.6）是影子深浅，脚像悬空就加大。`match`（0–1，默认 0.4）是人物受新场景光线影响的程度，像贴上去就加大。

原背景要均匀、不太暗，镜头固定，背景颜色最好不出现在衣服、头发和皮肤上。一次最多 300 秒。视频背景循环播放，不带声音。
