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

## K05 · 上集承诺（修订 1，待验证）

- 领域与阶段：编剧；episode
- 适用范围：编剧阶段的本版材料
- 何时提出：上集结尾提出选择，本集开头又在介绍背景
- 做法 1：从选择后的第一个动作接起。代价：新观众可能缺少背景
- 做法 2：先展示选择的后果再补背景。代价：会提前交代选择结果
- 不适用：独立单元或有意跳时
- 怎么验证：连看两集交界，询问观众刚才的选择造成了什么变化
- 出处（openbacklot，2026-12-21 核对）：apps/service/content.js。支持的判断：上集结尾提出选择，本集开头又在介绍背景
- 出处（zenstory-ai，2026-12-21 核对）：https://github.com/zenstory-ai/drama-skills/blob/main/skills/short-drama-write/SKILL.md。支持的判断：把上集留下的处境、当集变化与收尾放在一起检查
- 验证记录：暂无

## K06 · 当集兑现（修订 1，待验证）

- 领域与阶段：编剧；episode
- 适用范围：编剧阶段的本版材料
- 何时提出：相邻三集以同一个问题收尾，且未标明阶段性结果
- 做法 1：保留问题，让人物先为追问付出一个代价。代价：会占用下一场的时间
- 做法 2：延后答案，突出本集已排除的可能。代价：会缩小后续悬念范围
- 不适用：刻意表现停滞或循环
- 怎么验证：分别问三集结束时人物知道了什么，有进展就保留原稿
- 出处（openbacklot，2026-12-21 核对）：apps/service/content.js。支持的判断：相邻三集以同一个问题收尾，且未标明阶段性结果
- 出处（adoria111，2026-12-21 核对）：https://github.com/adoria111/emma-screenwriting-skills/blob/main/skills/em-logic-chain/SKILL.md。支持的判断：从阶段结果回看前置条件，分清人物说法与场上事实
- 出处（zenstory-ai，2026-12-21 核对）：https://github.com/zenstory-ai/drama-skills/blob/main/skills/short-drama-write/SKILL.md。支持的判断：把上集留下的处境、当集变化与收尾放在一起检查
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

## K08 · 角色知情范围（修订 1，待验证）

- 领域与阶段：编剧；episode
- 适用范围：编剧阶段的本版材料
- 何时提出：仅观众可见的原句随后被角色直接说出
- 做法 1：补一个角色获得线索的可见动作。代价：会提前交代信息来源
- 做法 2：改成试探并等对方反应。代价：会减弱人物的笃定感
- 不适用：旁白、全知视角、明确的诈问或已交代获知途径
- 怎么验证：沿时间顺序回看，指出说话人第一次可能获知线索的位置
- 出处（openbacklot，2026-12-21 核对）：packages/production/scene-batch.js。支持的判断：仅观众可见的原句随后被角色直接说出
- 出处（adoria111，2026-12-21 核对）：https://github.com/adoria111/emma-screenwriting-skills/blob/main/skills/em-logic-chain/SKILL.md。支持的判断：从阶段结果回看前置条件，分清人物说法与场上事实
- 出处（adoria111，2026-12-21 核对）：https://github.com/adoria111/emma-screenwriting-skills/blob/main/skills/em-dialogue/SKILL.md。支持的判断：先弄清说话意图，再判断每句台词的贡献
- 验证记录：暂无

## K09 · 参考片节奏迁移（修订 1，待验证）

- 领域与阶段：改编；storyboard、shot_prompt
- 适用范围：改编阶段的本版材料
- 何时提出：参考片明确标时且与计划镜长一致，原句试读估算超长
- 做法 1：保留原话，按信息点延后切换。代价：改变参考片节奏
- 做法 2：保留原切点，让后半句延续到反应镜。代价：减少可见口型
- 不适用：缺可靠时码、快嘴或对白跨镜
- 怎么验证：用实际录音比较两种剪法，核对原句和反应是否完整
- 出处（openbacklot，2026-12-21 核对）：packages/production/speech.js。支持的判断：参考片明确标时且与计划镜长一致，原句试读估算超长
- 出处（zenstory-ai，2026-12-21 核对）：https://github.com/zenstory-ai/drama-skills/blob/main/skills/short-drama-breakdown/SKILL.md。支持的判断：用相同口径看镜长、对白密度和节奏
- 验证记录：暂无

## K10 · 阶段造型（修订 1，待验证）

- 领域与阶段：分镜；storyboard、shot_prompt
- 适用范围：分镜阶段的本版材料
- 何时提出：同场同一人紧邻两镜的伤势、湿衣或衣色相互矛盾
- 做法 1：沿用变化后的造型直到下一次明确变化。代价：需同步后续参考图
- 做法 2：保留新状态，补交代恢复或换装的动作。代价：会增加过渡时间
- 不适用：回忆、梦境或已交代恢复和换装
- 怎么验证：对照生效场次、两张首帧和原片，确认人物状态
- 出处（openbacklot，2026-12-21 核对）：packages/production/schemas.js。支持的判断：同场同一人紧邻两镜的伤势、湿衣或衣色相互矛盾
- 出处（zenstory-ai，2026-12-21 核对）：https://github.com/zenstory-ai/drama-skills/blob/main/skills/short-drama-assets/SKILL.md。支持的判断：区分人物稳定特征与阶段性造型、伤势、持物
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
- 出处（zenstory-ai，2026-12-21 核对）：https://github.com/zenstory-ai/drama-skills/blob/main/skills/short-drama-storyboard/SKILL.md。支持的判断：写清动作两端、空间关系和首帧已发生的事实
- 验证记录：暂无

## K12 · 视线与轴线（修订 1，待验证）

- 领域与阶段：分镜；storyboard、shot_prompt
- 适用范围：分镜阶段的本版材料
- 何时提出：同场两人正反打标注了相同的左右视线
- 做法 1：插入能同时看见两人的定位镜。代价：可能打断对话
- 做法 2：保留直接切换，按站位核对两人视线。代价：需要复核机位和参照物
- 不适用：两人同看别处或有意打乱方向
- 怎么验证：静音连看，询问两人各在看谁
- 出处（openbacklot，2026-12-21 核对）：packages/production/schemas.js。支持的判断：同场两人正反打标注了相同的左右视线
- 出处（zenstory-ai，2026-12-21 核对）：https://github.com/zenstory-ai/drama-skills/blob/main/skills/short-drama-storyboard/SKILL.md。支持的判断：写清动作两端、空间关系和首帧已发生的事实
- 出处（calesthio，2026-12-21 核对）：https://github.com/calesthio/generative-media-skills/blob/main/skills/production/creative-direction/performance-direction/SKILL.md。支持的判断：让手势和视线服务人物目的，表演幅度适应景别
- 验证记录：暂无

## K13 · 竖屏多人调度（修订 1，待验证）

- 领域与阶段：分镜；storyboard、shot_prompt
- 适用范围：分镜阶段的本版材料
- 何时提出：竖屏多人镜写明边缘人物的脸或反应被遮裁
- 做法 1：将侧边人物移到前后景错开。代价：可能改变人物距离感
- 做法 2：给关键反应单独一镜。代价：会中断群像节奏
- 不适用：有意遮住旁观者或隐藏表情
- 怎么验证：在手机尺寸下指出是谁先作出反应
- 出处（openbacklot，2026-12-21 核对）：packages/production/schemas.js。支持的判断：竖屏多人镜写明边缘人物的脸或反应被遮裁
- 出处（zenstory-ai，2026-12-21 核对）：https://github.com/zenstory-ai/drama-skills/blob/main/skills/short-drama-storyboard/SKILL.md。支持的判断：写清动作两端、空间关系和首帧已发生的事实
- 验证记录：暂无

## K14 · 首帧抢先完成动作（修订 1，待验证）

- 领域与阶段：分镜；storyboard、shot_prompt
- 适用范围：分镜阶段的本版材料
- 何时提出：首帧门已打开，视频却要求从关门状态开始
- 做法 1：把首帧改到手触门把之前。代价：需重核首帧构图
- 做法 2：沿用已开门的首帧，从跨过门槛续拍。代价：会省去开门的动作
- 不适用：重播、倒放或多视角回看
- 怎么验证：连看首帧与第一秒，确认门只打开一次
- 出处（openbacklot，2026-12-21 核对）：packages/production/schemas.js。支持的判断：首帧门已打开，视频却要求从关门状态开始
- 出处（zenstory-ai，2026-12-21 核对）：https://github.com/zenstory-ai/drama-skills/blob/main/skills/short-drama-storyboard/SKILL.md。支持的判断：写清动作两端、空间关系和首帧已发生的事实
- 验证记录：暂无

## K15 · 表演目标（修订 1，待验证）

- 领域与阶段：分镜；storyboard、shot_prompt
- 适用范围：分镜阶段的本版材料
- 何时提出：紧张情绪只配了皱眉，缺少可见的行动目标
- 做法 1：给演员一个具体目的，例如防止对方看到票根。代价：动作可能泄露人物动机
- 做法 2：保留皱眉，让视线追随对方的手。代价：暗示可能过轻
- 不适用：刻意克制或不露手的表演
- 怎么验证：遮住对白，问观众人物在防谁或要做什么
- 出处（openbacklot，2026-12-21 核对）：packages/production/schemas.js。支持的判断：紧张情绪只配了皱眉，缺少可见的行动目标
- 出处（calesthio，2026-12-21 核对）：https://github.com/calesthio/generative-media-skills/blob/main/skills/production/creative-direction/performance-direction/SKILL.md。支持的判断：让手势和视线服务人物目的，表演幅度适应景别
- 验证记录：暂无

## K16 · 景别与动作幅度（修订 1，待验证）

- 领域与阶段：分镜；storyboard、shot_prompt
- 适用范围：分镜阶段的本版材料
- 何时提出：面部特写需要读到手部传递的信息
- 做法 1：放宽到同时容纳脸和手的景别。代价：表情细节变小
- 做法 2：另给手势细节后切回脸。代价：表情连续性会中断
- 不适用：画外声已足够，或镜头会转向手部
- 怎么验证：静音回看，确认能否辨认手势而非只看到脸
- 出处（openbacklot，2026-12-21 核对）：packages/production/schemas.js。支持的判断：面部特写需要读到手部传递的信息
- 出处（calesthio，2026-12-21 核对）：https://github.com/calesthio/generative-media-skills/blob/main/skills/production/creative-direction/performance-direction/SKILL.md。支持的判断：让手势和视线服务人物目的，表演幅度适应景别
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

## K18 · 暗部线索（修订 1，待验证）

- 领域与阶段：分镜；storyboard、shot_prompt
- 适用范围：分镜阶段的本版材料
- 何时提出：计划要求读清暗处道具上的关键信息
- 做法 1：让局部反光带出票面或刻字。代价：可能破坏暗调氛围
- 做法 2：移到人物经过光源时再给特写。代价：观众稍晚才得到线索
- 不适用：此刻有意隐藏线索
- 怎么验证：在手机上看导出片，记录第一次能读对信息的时刻
- 出处（openbacklot，2026-12-21 核对）：packages/production/stage-kits.js。支持的判断：计划要求读清暗处道具上的关键信息
- 出处（calesthio，2026-12-21 核对）：https://github.com/calesthio/generative-media-skills/blob/main/skills/production/creative-direction/lighting-direction/SKILL.md。支持的判断：结合场内光源、光向和反差判断连续性
- 验证记录：暂无

## K19 · 单镜动作负荷（修订 1，待验证）

- 领域与阶段：分镜；storyboard、shot_prompt
- 适用范围：分镜阶段的本版材料
- 何时提出：短镜内同时安排转身、交接、读字和说话
- 做法 1：在交接后切到读字和对白。代价：会改变原本的连续动作
- 做法 2：保留一镜，简化运镜并实排节拍。代价：画面动势会减弱
- 不适用：有意快放或已有完整可用的长镜
- 怎么验证：用原台词走一遍，核对动作先后和可见性
- 出处（openbacklot，2026-12-21 核对）：packages/production/schemas.js。支持的判断：短镜内同时安排转身、交接、读字和说话
- 出处（zenstory-ai，2026-12-21 核对）：https://github.com/zenstory-ai/drama-skills/blob/main/skills/short-drama-storyboard/SKILL.md。支持的判断：写清动作两端、空间关系和首帧已发生的事实
- 出处（bytedance，2026-12-21 核对）：https://github.com/bytedance/agentkit-samples/blob/main/skills/byted-sol-seedance-prompt/SKILL.md。支持的判断：分时段描述主体、动作、运镜与声音，明确参考素材分工
- 验证记录：暂无

## K20 · 参考素材分工（修订 1，待验证）

- 领域与阶段：分镜；storyboard、shot_prompt
- 适用范围：分镜阶段的本版材料
- 何时提出：同一人物同一造型属性明确指向不同参考
- 做法 1：给各参考分工，视频只管表演，图片只管造型。代价：会放弃视频中的服饰细节
- 做法 2：去掉冲突引用，仅保留造型依据。代价：表演约束会减弱
- 不适用：不同人物或分时换装。模型不支持或未授权不得提交
- 怎么验证：先查授权与模型能力，仅对照现有参考和原片核对造型漂移
- 出处（openbacklot，2026-12-21 核对）：packages/production/model-prompt.js。支持的判断：同一人物同一造型属性明确指向不同参考
- 出处（zenstory-ai，2026-12-21 核对）：https://github.com/zenstory-ai/drama-skills/blob/main/skills/short-drama-assets/SKILL.md。支持的判断：区分人物稳定特征与阶段性造型、伤势、持物
- 出处（bytedance，2026-12-21 核对）：https://github.com/bytedance/agentkit-samples/blob/main/skills/byted-sol-seedance-prompt/SKILL.md。支持的判断：分时段描述主体、动作、运镜与声音，明确参考素材分工
- 验证记录：暂无

## K21 · 动作切点（修订 1，待验证）

- 领域与阶段：剪辑；edit、review
- 适用范围：剪辑阶段的本版材料
- 何时提出：同一原片标注的动作内，相邻两段取材有重叠或缺口
- 做法 1：在接触前接入下一段，核对动作起势。代价：反应镜会提前
- 做法 2：从接触后续接，保留原片动作落点。代价：可能压缩反应时间
- 不适用：刻意重复、跳切或冲击回放
- 怎么验证：按正常速度连看切点两侧，确认只感受到一次完整动作
- 出处（openbacklot，2026-12-21 核对）：apps/service/craft-evidence.js。支持的判断：同一原片标注的动作内，相邻两段取材有重叠或缺口
- 出处（calesthio，2026-12-21 核对）：https://github.com/calesthio/generative-media-skills/blob/main/skills/production/post-production/editing-montage/SKILL.md。支持的判断：从每个切点的叙事作用检查时空、运动和声画衔接
- 验证记录：暂无

## K22 · 声音先行（修订 1，待验证）

- 领域与阶段：剪辑；review
- 适用范围：剪辑阶段的本版材料
- 何时提出：成片硬切换场，新场次分镜标明可辨认的声源
- 做法 1：确认原声可用后，让新场声先于画面进入。代价：可能提前泄露地点
- 做法 2：保持同步硬切，完整保留新场的第一个声音。代价：空间转换更突然
- 不适用：声音会泄露人物、设计性硬切或没有可用原声
- 怎么验证：盲听后再看画面，记录辨认新空间的时点
- 出处（openbacklot，2026-12-21 核对）：apps/service/craft-evidence.js。支持的判断：成片硬切换场，新场次分镜标明可辨认的声源
- 出处（calesthio，2026-12-21 核对）：https://github.com/calesthio/generative-media-skills/blob/main/skills/production/post-production/editing-montage/SKILL.md。支持的判断：从每个切点的叙事作用检查时空、运动和声画衔接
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

## K24 · 漫剧静帧（修订 1，待验证）

- 领域与阶段：分镜；storyboard、shot_prompt、review
- 适用范围：分镜阶段的本版材料
- 何时提出：相邻两张静帧需要表现一次关键动作变化
- 做法 1：换成能看清变化结果的关键原画。代价：会省去动作过程
- 做法 2：接入已有的动作镜头。代价：动静风格可能不一致
- 不适用：有声画卷或有意停格
- 怎么验证：关掉声音，核对交接或状态变化是否可见
- 出处（openbacklot，2026-12-21 核对）：apps/service/delivery.js。支持的判断：相邻两张静帧需要表现一次关键动作变化
- 出处（zenstory-ai，2026-12-21 核对）：https://github.com/zenstory-ai/drama-skills/blob/main/skills/short-drama-storyboard/SKILL.md。支持的判断：写清动作两端、空间关系和首帧已发生的事实
- 出处（zenstory-ai，2026-12-21 核对）：https://github.com/zenstory-ai/drama-skills/blob/main/skills/short-drama-edit/SKILL.md。支持的判断：记录入出点、声音、字幕和选择理由
- 验证记录：暂无

## K25 · 字幕抢先揭示（修订 1，待验证）

- 领域与阶段：字幕；review
- 适用范围：字幕阶段的本版材料
- 何时提出：一句字幕包含答案，识别词时码在答案前有明显停顿
- 做法 1：保留原文，试在停顿处分成两条字幕。代价：后一条阅读时间缩短
- 做法 2：保留整句，试把入点推近答案。代价：前半句字幕会晚于声音
- 不适用：有意先读到答案。锁词或锁时码时只报告
- 怎么验证：对照实际成片，检查何时读到答案及后半句能否读完
- 出处（openbacklot，2026-12-21 核对）：packages/media/asr-align.js。支持的判断：一句字幕包含答案，识别词时码在答案前有明显停顿
- 出处（zenstory-ai，2026-12-21 核对）：https://github.com/zenstory-ai/drama-skills/blob/main/skills/short-drama-write/SKILL.md。支持的判断：把上集留下的处境、当集变化与收尾放在一起检查
- 出处（zenstory-ai，2026-12-21 核对）：https://github.com/zenstory-ai/drama-skills/blob/main/skills/short-drama-edit/SKILL.md。支持的判断：记录入出点、声音、字幕和选择理由
- 验证记录：暂无

## K26 · 返修归因（修订 1，待验证）

- 领域与阶段：审片；review
- 适用范围：审片阶段的本版材料
- 何时提出：同镜同版分镜的连续两次拍摄都留下相同的失败证据
- 做法 1：从分镜、参考图到原片逐项找首次出现问题的位置。代价：需要回看前期材料
- 做法 2：对照两版原片与剪辑入出点，先排查剪辑影响。代价：可能仍需追溯拍摄输入
- 不适用：未确认同一问题或证据不足时不推断原因
- 怎么验证：指出首次可复现的版本与时间点，证据不足就列待查项
- 出处（openbacklot，2026-12-21 核对）：apps/service/craft-evidence.js。支持的判断：同镜同版分镜的连续两次拍摄都留下相同的失败证据
- 出处（zenstory-ai，2026-12-21 核对）：https://github.com/zenstory-ai/drama-skills/blob/main/skills/short-drama-review/SKILL.md。支持的判断：用具体位置和证据定位问题，审查与改稿分离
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
- 出处（zenstory-ai，2026-12-21 核对）：https://github.com/zenstory-ai/drama-skills/blob/main/skills/short-drama-review/SKILL.md。支持的判断：用具体位置和证据定位问题，审查与改稿分离
- 验证记录：暂无
