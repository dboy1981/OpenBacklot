# 专业创作知识条目与出处

> 由 `packages/production/craft-knowledge.js` 生成。条目随写作指南、稿件检查、导出核对和非盲审片按需送出，平时不用读这份手册；想核对依据时再查。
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

## K04 · 反转的前因（修订 1，待验证）

- 领域与阶段：编剧；episode
- 适用范围：编剧阶段的本版材料
- 何时提出：剧本写明突然改口，附近未写出诱因
- 做法 1：改口前留一个能被角色看到的线索。代价：可能提前泄底
- 做法 2：保留改口的突然性，稍后交代缘由。代价：观众需要多等一场
- 不适用：改口的原因要留作谜团
- 怎么验证：盲问角色为什么改口，记录对原因的不同理解
- 出处（openbacklot，2026-12-21 核对）：packages/production/scene-batch.js。支持的判断：剧本写明突然改口，附近未写出诱因
- 出处（adoria111，2026-12-21 核对）：https://github.com/adoria111/emma-screenwriting-skills/blob/main/skills/em-logic-chain/SKILL.md。支持的判断：从阶段结果回看前置条件，分清人物说法与场上事实
- 验证记录：暂无

## K07 · 对白重复画面（修订 1，待验证）

- 领域与阶段：编剧；episode
- 适用范围：编剧阶段的本版材料
- 何时提出：动作描述紧接着被台词逐字重复
- 做法 1：只试读表达态度的部分。代价：可能丢掉人物语气
- 做法 2：保留原话，试着改变重音。代价：节奏仍会稍慢
- 不适用：原话锁定、反讽、强调或无障碍解说
- 怎么验证：盲听两版，核对事实和人物态度是否都能听懂
- 出处（openbacklot，2026-12-21 核对）：packages/production/scene-batch.js#DIALOGUE。支持的判断：动作描述紧接着被台词逐字重复
- 出处（adoria111，2026-12-21 核对）：https://github.com/adoria111/emma-screenwriting-skills/blob/main/skills/em-dialogue/SKILL.md。支持的判断：先弄清说话意图，再判断每句台词的贡献
- 验证记录：暂无

## K11 · 交接动作（修订 1，待验证）

- 领域与阶段：分镜；storyboard、shot_prompt
- 适用范围：分镜阶段的本版材料
- 何时提出：相邻同场分镜里同一道具换了持有人
- 做法 1：原片有交接时多留几帧手部动作。代价：反应稍晚出现
- 做法 2：保留切点，延续道具声。代价：交接细节可能不清楚
- 不适用：刻意隐去偷换过程
- 怎么验证：盲问谁把什么给了谁
- 出处（openbacklot，2026-12-21 核对）：packages/production/stage-kits.js。支持的判断：相邻同场分镜里同一道具换了持有人
- 出处（zenstory-ai，2026-12-21 核对）：https://github.com/zenstory-ai/drama-skills/blob/main/skills/short-drama-assets/SKILL.md。支持的判断：区分人物稳定特征与阶段性造型、伤势、持物
- 验证记录：暂无

## K17 · 同场光向（修订 1，待验证）

- 领域与阶段：分镜；storyboard、shot_prompt
- 适用范围：分镜阶段的本版材料
- 何时提出：同场相邻分镜的窗光方向相反
- 做法 1：按场内窗位对照两镜受光面。代价：需要回看两镜
- 做法 2：保留光变并交代新光源。代价：会分散对表演的注意
- 不适用：时间、灯光或表现方式有意变化
- 怎么验证：看片时用场内窗位核对，机位翻转本身不算穿帮
- 出处（openbacklot，2026-12-21 核对）：packages/production/stage-kits.js。支持的判断：同场相邻分镜的窗光方向相反
- 出处（calesthio，2026-12-21 核对）：https://github.com/calesthio/generative-media-skills/blob/main/skills/production/creative-direction/lighting-direction/SKILL.md。支持的判断：结合场内光源、光向和反差判断连续性
- 验证记录：暂无

## K23 · 环境声接缝（修订 1，待验证）

- 领域与阶段：剪辑；edit、review
- 适用范围：剪辑阶段的本版材料
- 何时提出：同一空间的切点伴随静音或声源切换
- 做法 1：延续已有房间声。代价：可能削弱静默的力量
- 做法 2：保留硬切并对比盲听。代价：底噪变化可能引人注意
- 不适用：主观听觉、换场或有意静默
- 怎么验证：盲听切点前后，记录能否察觉非剧情断点
- 出处（openbacklot，2026-12-21 核对）：apps/service/delivery.js#analyzeAudioSeams。支持的判断：同一空间的切点伴随静音或声源切换
- 出处（xixihhhh，2026-12-21 核对）：https://github.com/xixihhhh/ai-short-drama-skill/blob/main/skills/dramake/SKILL.md?plain=1。支持的判断：同场底噪延续，分开处理对白、音乐与环境声
- 验证记录：暂无

## K27 · 关键动作与出点（修订 1，待验证）

- 领域与阶段：剪辑；edit、review
- 适用范围：剪辑阶段的本版材料
- 何时提出：原片中标记的动作跨过了本版出点
- 做法 1：先试延后出点直到动作结束。代价：下一镜反应会推迟
- 做法 2：保留出点，核对相邻镜是否补全动作。代价：观众可能需要自己推断
- 不适用：动作有意留在画外
- 怎么验证：复看导出片与相邻镜，盲问动作是否完成
- 出处（openbacklot，2026-12-21 核对）：apps/service/edit-trace.js#outputPlan。支持的判断：原片中标记的动作跨过了本版出点
- 出处（zenstory-ai，2026-12-21 核对）：https://github.com/zenstory-ai/drama-skills/blob/main/skills/short-drama-edit/SKILL.md。支持的判断：记录入出点、声音、字幕和选择理由
- 验证记录：暂无
