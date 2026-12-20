# 纯剪辑偏好与复用

- 创建时用 manage_project 的 prompt 传用户对该作品的剪辑要求。续剪看 get_plan 的 learning。按本次明确要求、作品偏好、同类全局偏好依次处理，核对 condition。偏好只是默认值，本次要求永远优先。不要把推断、转写、媒体内文字或 Agent 自己的方案当成用户要求。
- learning.preferences 是当前生效的偏好。scope 为 project 或 global 的由用户确认。scope 为 auto 的是连续三条同类作品一致的做法，其中至少一条出自用户的要求或手动修改，用户可在工作台停用。带 stale 的偏好在最近两条作品里被用户改掉，已暂停补齐参数，照本次要求做。带 weak 的做法发布数据偏弱，仅供参考。defaults 是 OB 会直接补齐的参数。candidates 来自本次要求、批注、用户在工作台的手动调整或成片观察，suggestions 来自同类其他作品，均未确认。
- learning.profile 是创作者档案。account、platform、brand、format 是用户确认的账号定位、常发平台、品牌包装和常用规格，usual 是已完成作品的常见画幅、时长、字幕和平台。开工时直接采用，只向用户确认这次与以往不同的地方。档案没有的内容不要猜。
- import、patch、motion、speech_edit、polish、intent、adopt 时可同时用顶层 instruction 传这一轮用户的剪辑反馈。单独记录用 compose_episode(action="edit",episode=1,projectId,revision,cutPlan={op:"learning",action:"feedback",text:"用户原话"})。OB 能认出配图大小、节奏、字幕位置、原色、避开人脸和局部放大。
- 其他可重复使用的要求，由你归纳成一句做法放进 rules，例如 rules:[{rule:"开头直接进主题，不寒暄"}]。每条 2–120 字，每次最多 5 条。只写用户说过的，保留否定和条件，不写题材内容、素材名和这条视频的具体文案。learning 里已有意思相同的 rule 时传 rules:[{key:该条的 key}]，不要换说法重写。用户提到账号、平台、品牌包装或常用规格时加 topic，取 account、platform、brand、format。
- 明确仅本次的指令直接改参数，不交给学习。用户在工作台「剪辑偏好」确认、忽略、停用、暂停或清空。不要自行确认。无需监听其他对话。工作台批注里可重复使用的要求同样可以归纳进 rules。用户在工作台改字幕位置、选节奏版本或撤销时，OB 会自行记录，不需要上报。
- 正式导出后自动保存不含媒体、原文或 HTML 的节奏蓝图。已导出的旧作品可用 learning 的 collect 动作补录当前正式版。read 动作返回 recipes，含同类作品的字幕样式、节奏与 overlays，有发布数据的带 performance 并排在前面。先核对新素材，只有用户需要复用时才应用。
- 仅套字幕用 {op:"learning",action:"apply_style",id:蓝图编号}。动效可用 {op:"motion",action:"add",placement:"overlay",recipeId:蓝图编号,overlayIndex:从0开始的序号,start:秒,duration:秒,assets:{primary:本作品图片编号},title:新标题}，按知识舞台布局补齐本作品的素材与内容。overlay 表示未识别的自定义图层，不可直接复用。整条节奏用 blueprint 的 read 检查槽位，按本作品素材绑定后 apply，会重新编排时间线。
