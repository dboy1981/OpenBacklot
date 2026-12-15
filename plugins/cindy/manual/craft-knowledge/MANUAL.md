# 专业创作知识条目与出处

> 由 `packages/production/craft-knowledge.js` 生成。条目随 `get_writing_guide` 和 `inspect_stage` 按需送出，平时不用读这份手册；想核对依据时再查。
> 状态为“待验证”的条目只有资料依据，创作效果还没有经过试片，建议里会标“待试片”。所有建议都可以跳过。

## K01 · 悬疑揭示（修订 1，待验证）

- 领域与阶段：编剧、剪辑；storyboard、shot_prompt、edit、review
- 适用范围：作者明确要求观众延后看懂的悬念段落
- 何时提出：要求最后才看懂，而前面的镜头已经露出答案
- 做法 1：把提前露出答案的画面改拍背面或遮住关键信息，把可读的特写留到揭示的那一刻。代价：铺垫变弱，观众少一条线索
- 做法 2：保留一角或轮廓作线索。代价：要逐镜核对是否已经能读出答案
- 不适用：作者要观众比角色先知道真相
- 怎么验证：第一次看的人在哪个时点看懂；提前看懂时能指出泄底的画面
- 出处（openbacklot，2026-12-15 核对）：packages/production/guides.js · audience_knows。支持的判断：剧本节拍里记录观众与角色的信息差
- 出处（davidbordwell.net，2026-12-15 核对）：https://www.davidbordwell.net/blog/2013/11/29/hitchcock-lessing-and-the-bomb-under-the-table/。支持的判断：观众提前知情和随角色一起发现，产生的体验不同
- 验证记录：暂无

## K02 · 对白反应与停顿（修订 1，待验证）

- 领域与阶段：剪辑、表演；storyboard、shot_prompt、edit
- 适用范围：听者的反应有叙事价值的对白
- 何时提出：一句对白的尾部有可用的听者反应
- 做法 1：话音未落就切到听者，原声延续。代价：少看说话人的表情
- 做法 2：说完再切。代价：保住表演，节奏可能变慢
- 不适用：作者要求整句口型可见，或听者此时还没听到关键信息
- 怎么验证：同一条原声只改画面切点，比较两版哪版的潜台词更清楚
- 出处（openbacklot，2026-12-15 核对）：packages/production/storyboard-guide.js · 多人同场；apps/service/edit-beats.js · paceEvidence。支持的判断：听者反应可以另给画面，节奏分析会保护带反应的停顿
- 出处（adobe.com，2026-12-15 核对）：https://www.adobe.com/creativecloud/video/post-production/cuts-in-film。支持的判断：L-cut 让上一镜的声音延续到下一镜
- 验证记录：暂无

## K03 · 配乐让位于关键音效（修订 1，待验证）

- 领域与阶段：声音；storyboard、shot_prompt、edit
- 适用范围：关键声音与配乐重叠、且原声可用的段落
- 何时提出：观众必须听见的声音与配乐重叠
- 做法 1：在这个声音附近局部压低配乐。代价：音乐保持连续，可能听出音量起伏
- 做法 2：把音乐入点延后到这个声音之后。代价：声音更清楚，情绪起点跟着后移
- 不适用：目标是刻意掩盖声源；原片没有这个声音时先报告缺口，不做处理
- 怎么验证：用原音量试听，听的人能否说出声音来源，音乐是否突兀
- 出处（openbacklot，2026-12-15 核对）：packages/production/guides.js · bgm_and_sfx。支持的判断：导演示例里保留实音、摊牌前压低配乐的做法
- 出处（adobe.com，2026-12-15 核对）：https://helpx.adobe.com/premiere/desktop/add-audio-effects/adjust-volume-and-levels/automatically-duck-audio.html。支持的判断：可以让音效触发背景音乐降低音量
- 验证记录：暂无
