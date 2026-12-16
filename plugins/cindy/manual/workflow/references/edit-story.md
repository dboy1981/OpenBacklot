# 多版粗剪与声画一起返剪

用 `compose_episode(action="edit",episode=1,projectId,revision,cutPlan)`。以下示例为 cutPlan，时间单位为秒。

1. **自动粗剪**。用户未指定逐段顺序时，用 `{op:"story",sampleNext:true}`。只检查当前时间线，按原片时间去重。coverage 表示已看范围，空标注也计为已看。切换 order 可选 natural（环境开场）、hook（问句或反应开场）、original（原序）。maxClips 默认 8，可选 2–24。
    - 若有 story.sample，核对最多 8 张本机抽帧后，沿用 order 和 maxClips，传 `{op:"story",answer:{key,observations:[{first:1,last:2,text:"女子抬眼"}]}}`。帧号从 1 开始，无法判断传空数组。回填后自动取下段，不用手抄素材编号或时间码。sampleNext:false 可停止继续取帧。不会自动派发模型。
    - steps 是入选段落，未入选的区间不会进入试片。对白按整句选取。ready=false 时不导出。试剪用同一 revision 和 `{op:"story",order,maxClips,token}`，token 来自 story.token。相同方案已导出时返回 reused 和 output。检查候选，用户选定后才 adopt。
    - 用户要比较开场或叙事方案时传 `{op:"story",order:"compare"}`。查看 story.options 中的开场、顺序和时长，用同一 revision、maxClips 和整组 token 试剪。等效时间线只渲染一版。用 `{op:"compare",batch:job.id}` 直接查原任务进度和排序，复用整组时直接读 comparison。不要重新提交，不自动采纳。
    - 用 `{op:"story",order:"compare",goal:"suspense"}` 按目标选镜，回填和试剪都沿用 goal。balanced 为默认均衡，suspense 偏好问句或反应，emotion 优先动作接反应，ad 需要画面标注里的明确产品信息，talk 按带时间文稿选整句。目标会影响第三种开场和评分。
    - 已有试片优先用 `{op:"compare",batch,goal:"emotion"}` 重评，不派发模型、不渲染、不修改原推荐。读取 goalLabel、missing、recommended 和 ranks 中的 reasons、deductions。missing 非空时仅给均衡分，不强选。目标打分是剪辑偏好规则，不能预测观众反应。
    - 均衡模式从切点评分扣除对白遗漏（最多 15 分）、原相邻动作或提问与反应被拆开（最多 10 分）、不足半秒的段落（每段 2 分，最多 8 分）。指定目标时长另计偏差。无文稿不推断对白。首两版差距不足 3 分、只有一版或首选有句内切点时不推荐。评分不衡量剧情或表演优劣。
2. **跨版本返剪**。按同批 compare 结果中的 version 编号，不能按排名推断。用 `{op:"recut",batch,brief:"保留第二版开头，后面换成第一版，节奏再快一点"}` 预览。省略 batch 默认当前修订最近一批多方案粗剪。可保留前一至三段，替换另一版同样段数，从后续跳过完整重复，部分重叠或截句时拒绝。不强制变速，只缩短后续可安全删除的静音。
    - 核对 recut.steps、notes、join。沿用 revision、batch、brief 及 recut.token 试剪。返回 reused 时直接查看 output，否则用 compare 和本次 job.id 查回。选定后再 adopt。
    - 同批局部替换（含原声）用 `{op:"recut",batch,brief:"第3秒到第5秒换成第二版，其他地方别动"}`。默认底版为第一版，也可指定“第二版第3到5秒换成第一版”。各版按播放时间等长替换，保留底版其余内容，重复仅提示。核对 recut.joins 的入点和出点。
    - 延长动作用 `{op:"recut",brief:"这个眼神多留半秒"}`，默认当前时间线，指定第几版则按该候选处理。依赖已有画面标注，可加秒数消歧。只对该段画面和原声变速，延长 0.1–3 秒且不低于半速。避开已标注的对白。两类操作均先看方案，再用原 brief、revision、batch（如有）和 token 试剪。
    - 局部替换加 seam:true 会比较严格版和接点修复版。先看 recut.seam 的 changed、notes、duration 和 joins，沿用 seam:true 和本次 token 试剪。写“其他地方别动”时锁住区间外的画面与声音。可调整时，单个接点按同源重复最多收短底版 2.5 秒（非重复余量最多 0.3 秒），按亮度差最多微调 0.24 秒。明显的音量变化可在有声侧加 25 毫秒淡化。仅对有时间文稿的对白提供保护，需试听。没有改善时只保留严格版。用 compare 和 job.id 对照 edition，复用时按 recutResults 的严格版、修复版顺序直接查看，不自动采纳。
