<h1 align="center">
  <img src="apps/workbench/favicon.svg" width="64" height="64" alt=""><br>
  OpenBacklot
</h1>

<p align="center"><strong>开放片场 · 从一句灵感到多平台发布，本地 AI 短片与短剧一条龙工作台</strong></p>

<p align="center">
  <a href="README.md">English</a> ·
  <a href="https://github.com/dboy1981/OpenBacklot/releases/latest">下载</a> ·
  <a href="#一条龙工作流程">一条龙流程</a> ·
  <a href="#快速开始">快速开始</a> ·
  <a href="#工作台一览">截图</a> ·
  <a href="#多平台发布与复盘">打包与发布</a> ·
  <a href="#接入其他-agent">接入 Agent</a> ·
  <a href="#从源码运行">源码运行</a>
</p>

![从一句灵感到一部短片。视频 Studio 正在剪辑《末班车》，下方是画面、配乐和字幕轨。](.github/readme/hero-zh.webp)

<p align="center">
  <a href="LICENSE"><img src=".github/readme/license.svg" alt="MIT License"></a>
  <a href="#从源码运行"><img src=".github/readme/node.svg" alt="Node.js 22.13+"></a>
  <a href="#接入其他-agent"><img src=".github/readme/mcp.svg" alt="MCP · stdio"></a>
  <a href="https://glama.ai/mcp/servers/dboy1981/OpenBacklot"><img src="https://glama.ai/mcp/servers/dboy1981/OpenBacklot/badges/score.svg" alt="OpenBacklot MCP server on Glama"></a>
  <a href="https://www.tensorblock.co/mcp/servers/github-dboy1981-openbacklot-d8bfb391"><img src="https://mcp-index.tensorblock.co/v1/servers/github-dboy1981-openbacklot-d8bfb391/badge.svg" alt="Indexed on TensorBlock MCP Index"></a>
</p>

开放片场（OpenBacklot，简称 OB）是跑在你自己电脑上的开源 AI 制片与视频工作台。从**一句灵感写剧本、拆分镜、审核素材出片，到视频 Studio 精剪与合成，再到生成大字海报封面、打包多平台发布与发后复盘**，整套流程落在同一个本地作品目录里。如果你手里已有拍好的素材或成片，也可以直接导入剪辑、打包和发布。

## 一条龙工作流程

**创作判断交给 Agent，重复整理与工程执行交给 OB，关键拍板权留在你手里。** 多个 Agent 连接同一本机工作区时，随时都能接着做同一部作品，读到已采纳版本、在途订单和审核记录。

```mermaid
flowchart LR
  A["① 创意起盘<br/>剧本 · 设定 · 分镜"] --> B["② 审核出片<br/>定妆 · 生图 · 出视频"]
  B --> C["③ Studio 精剪<br/>画面 · 字幕 · 配乐 · 动效"]
  C --> D["④ 打包发布<br/>海报封面 · 10 平台分发"]
  D --> E["⑤ 数据复盘<br/>沉淀偏好 · 反哺下集"]
  E -. "续集自动沿用" .-> A
```

| 阶段 | 你做什么 | Agent 做什么 | OB 替你做什么 |
| --- | --- | --- | --- |
| **① 创意起盘** | 给一句梗概、导入原稿，或发一条参考片要求拉片改编 | 写大纲、导演设定、剧本、分镜，决定节奏与揭晓时机 | 保存每版稿件与差异，核对片长、对白时长和镜号；支持动态故事板与 3D 白模预演 |
| **② 审核出片** | 选介入档位（全自动 / 联合导演 / 专业制作），按需拍板 | 选角色造型、安排机位与试拍，看片判断留用、剪辑或重拍 | 整理参考图与上一镜尾帧，跟踪生成订单与预算，盲审成片并记录动作与接戏证据 |
| **③ Studio 精剪** | 在时间线调切点、删口播停顿、挑动效和配乐，确认成片 | 跨版本拼接好片段、设计动效与口播节奏、按节拍卡点 | 5 层所见即所得时间线、自动避让高亮字幕、本机配音/配乐混音，导出 MP4/SRT 及 FCPXML/OTIO/剪映草稿 |
| **④ 打包发布** | 一键生成目标平台发行包，换封面帧或重做，确认后发布 | 拟定平台适配标题、正文与话题，按通道走浏览器草稿箱或外部发布 MCP | 生成独立发行包（可选 FFmpeg 转码不改母版 + 离线 Chrome 大字海报封面 + 规格预检），维护防重发布台账 |
| **⑤ 复盘迭代** | 登记播放、完播率、流失秒数和评论反馈 | 读取复盘结论与历史通过率，避开上一集的节奏和选模坑 | 汇总全作品跨集发布矩阵，一键将复盘结论沉淀为本作品「创作偏好」，续集自动生效 |

> **不必从零拍短剧。** 如果手里已有口播原片、产品视频、歌曲素材或现成成片，可以直接从 **③ 视频 Studio** 开始精剪，甚至直接跳到 **④ 多平台打包发布**。

## 快速开始

在存放素材的电脑上选择一种接入方式：

| 使用环境 | 安装方法 |
| --- | --- |
| [Cindy 桌面端](plugins/cindy/GUIDE.zh-CN.md) | 在「插件」页导入 [`.cindy` 文件](https://github.com/dboy1981/OpenBacklot/releases/latest)，启用开放片场，内置 Node.js 与后台派单。 |
| [DeepSeek Harness](plugins/deepseek/README.md) | 将[插件 ZIP](https://github.com/dboy1981/OpenBacklot/releases/latest) 解压到长期保留的目录。在「插件 → 添加插件 → 安装第三方插件」中选择含 `package.json` 的 `dsh-plugin-openbacklot` 目录并启用。 |
| 其他 MCP 客户端（Claude Code、Codex、Cursor、Antigravity 等） | 运行 `npx skills add dboy1981/OpenBacklot --skill openbacklot` 装入接入引导 Skill，让 Agent 自动安装并配置，或[手动通过 stdio 接入](#接入其他-agent)。 |

装好后打开聊天，发这一句话就能跑起第一部作品。**写剧本和分镜只需要当前 Agent，可以等开拍前再配出图和出片模型。**

> 用 OB 新建短剧《末班车》。雨夜，售票员在末班电车旁捡到一张日期是明天的车票。写一集约一分钟的悬疑短剧，先把剧本交给我审，暂不出图出片。

收到剧本后，在运行 OB 的电脑上打开一次性工作台审核链接，采纳或直接写修改意见（比如“先让观众听见打票机响，等售票员抬头，才给车票日期的特写”）。

[![《末班车》第 1 集剧本在工作台待审核，可直接采纳最新版、查看改动或退回修改](.github/readme/review.webp)](.github/readme/review.webp)

**已有剧本、角色图或拍好的视频？** 直接交给 Agent 并说明哪些保留，或在工作台导入，把已有视频对应到镜号，再让 Agent 补齐缺少的镜头。

## 工作台一览

下面用《末班车》示例工程顺着一条龙流程看一遍核心界面。分镜和时间线画面取自同一张[概念剧照](plugins/cindy/assets/readme/last-tram.webp)，点击截图可看大图。

### 1. 选作品、审分镜，按你的节奏推进拍摄

| 作品库与样板 | 逐镜检查分镜 |
| --- | --- |
| [![剧集作品页展示六部作品的封面和两个短剧样板](.github/readme/gallery.webp)](.github/readme/gallery.webp) | [![《末班车》六个镜头的景别、时长和首帧审核状态](.github/readme/storyboard.webp)](.github/readme/storyboard.webp) |
| 从封面进入作品、用「末班车」样板起步，或直接在卡片打开 Studio 与多平台发布。 | 逐镜比较景别、时长和首帧状态，决定哪一镜才露出车票。 |

**介入程度由你定：**
- **全自动导演**：在你确认的授权和预算内 0 中途停顿跑完出片与整片盲看，兜底镜头会在交付页如实标出。
- **联合导演**：先请你确认角色定妆与画风，再批量出片并在交付前执行整片匿名盲看。
- **专业制作**：逐稿、逐镜亲自审核采纳。任何模式遇到需要新授权或额度不足时都会暂停等你确认。

**换个对话也能续拍：** 只要说一句 `用 OB 接着做《末班车》第 1 集，先查上次的任务，告诉我下一步需要我决定什么`，Agent 会从制作单找回已采纳版本、在途任务和待审结果，不丢进度、不重复下单。

<details>
<summary>查看制作单、动作核对、漫剧预演与创作建议细节</summary>

- **跟进拍摄与预算**　「制作现场」按镜号列出生成中、待确认、遇到问题的镜头及订单数；结果不明的订单标为“待核对原单”，避免盲目重下。支持经济 / 均衡 / 旗舰三档单集成本估算。
- **核对关键动作与溯源**　查“手指离开车票”会列出看到动作的原片和秒数，搜“回首”也能命中记成“回头”的片段并标出命中词。对比任意两版剪辑与退回意见，多作品积累的脱敏通过率也会按风险类别辅助新作品选模。
- **创作建议只在用得上时出现**　例如设定“最后才看清日期”而第 1 镜提前露出时，OB 在分镜指南里附带具体建议与权衡，可跳过也可在项目设置里关闭。
- **按变化巡检**　制作计划的 `preShootChecks.audit` 列出变化镜头、相邻接缝和待核实证据。用 `inspect_stage(kind="gate", includeWarnings=true)` 查看运镜、画幅和锁词提醒。剧本、分镜、非盲审片和剪辑质检按证据给一条主建议，可用 `craftAdvice=false` 关闭或用 `craftPaused` 暂停指定编号。 27 条建议仍待试片。跨集检查只读相邻的已采纳剧本。字幕提前揭示须有与原文一致的识别词时码，返修对比须有同镜连续两版的相同失败记录。建议不会改稿或触发重拍。
- **长对话自动转交**　在 Cindy 里，一轮内剪辑或逐镜准备次数较多时，OpenBacklot 会要求 Agent 用 `cutPlan={op:"delegate",brief}` 把剩余工作交给独立任务。新任务不带旧对话，进度存进同一作品，只交回简短总结。读取、审片和交片不受限制。想留在当前对话，可在作品设置把「长对话处理方式」改为只提醒。
- **本机剪辑流水线与精简回执**　视频 Studio 的 MCP 回执默认省略内联代码动效源码和逐行字幕布局（需查看时传 `includeDetails=true` 或 `read(scope="overlays", includeHtml=true)`）；导出等异步操作支持启动即传 `waitMs`（最长 120 秒）减少空转轮询；`cutPlan={op:"pipeline", steps:[...]}` 可在一次调用内按序在本机执行最多 12 个确定性步骤（如 `patch → loudness → render → mix_audit`）并自动串联版本号。
- **审片少传图**　每版视频看一张拼图，每张图片看缩小副本（`reviewImage`，长边 1024，多视图 1536），原图不变。要核对脸或手时，`inspect_review_media(frames=[秒数])` 只补一张 720 宽单帧，图片可用 `crop` 放大一处。
- **查看每步用时和 Token**　制作计划的每一镜列出等素材、审片用时和 Token，合计里另列合成、衔接与停顿。Cindy 用量按请求时间归到镜头，没有依据的部分单独列出，不分摊。已记录用量达到单镜 300 万或单集 2500 万 Token 时暂停重拍，可在作品策略里调整 `maxTokensPerShot` 与 `maxTokensPerEpisode`（0 为不限）。Blender 视频白模默认关闭，可在项目设置里开启。
- **查阅创作依据**　用 MCP 读取 `openbacklot://craft/catalog` 查看目录，按建议的 `sourcesUri`（如 `openbacklot://craft/K09`）查看两种做法、代价和出处。改编视频时可在 `adapt_analyze` 和 `adapt_draft` 的 `options.beats` 中标注 `sourceStart` 与 `sourceEnd`（秒）。只有明确标注且与计划镜长匹配时才比较对白估读时长。
- **创作试片**　在「成片 → 创作试片」选同集两版和一条建议，写明唯一改动，可附新增成本。OB 随机排列 A/B。看完两版后确认独立观众反馈，未确认只记演练。作者可单独复核误报、删除记录。用 `compose_episode(action="viewer_cut", projectId, episode, audience={mode:"craft_report"})` 读取汇总。结果不影响采纳或知识条目状态。
- **手机复查交付版**　`compose_episode(action="verify", projectId, episode, mediaId)` 附带 360 像素安全区联看图。新烧录字幕按渠道留边，过快的句子只提示、不改时码。实际字形是否被遮挡仍需看成片。
- **漫剧原画与台词预演**　对 Agent 说「用漫剧方式做第 1 集，先看整集原画和对白节奏，空镜尽量用本机运镜」，或传 `production_plan(action="propose", template="delivery", episode=1, motionComic=true)`：先用原画联看图与配音试听核对台词时长，适合的空镜与反应镜走本机运镜，不消耗视频生成额度。
- **等待出片与核对用量**　使用支持 `wait_result` 的 Mivo 通道时，OB 登记订单后会在 `waitCall` 里给出原任务号和下载参数，Agent 一次调用即可等待并下载，超时沿用原单续查，下载完成后把回执作为 `waitResult` 交给 `attach_media` 即可入库并初检（旧通道仍可分步查询和下载）。按集查用量时可看到整部作品历次对话中单轮缓存读取量的最高值；作品合计已包含分集数据，供应商未回报的用量保留为未知。
- **人机协作防覆盖与精细裁剪**　在 Studio「指着说」派给 Agent 的批注支持将修改摘要与预览成片挂回原批注，就地对比、一键采纳或撤回至批注前版本（`cutPlan={op:"note", action:"resolve"|"accept"|"revert"}`）；分镜里手动修改的台词/提示词可开启锁定（`locked_fields`），防止 Agent 批量润色覆盖，拆合镜头可用 `lineage_shot_ids` 保留旧镜素材历史；替换角色定妆照或音色样本后，受影响镜头自动标脏提醒；启动或调整制作计划时支持逐镜/逐项取消勾选跳过（`excludedShots` / `excludedSteps`）；短镜头可用 `cutPlan={op:"speed_pad", action:"plan"|"pad"|"restore"}` 慢放凑足视频模型最小时长，生成后精确回速并恢复原音轨。

![工作台制作单显示待审剧本和后续步骤](plugins/cindy/assets/readme/production.webp)

</details>

### 2. 视频 Studio 统一精剪（短剧分集 & 自由剪辑）

**剪辑偏好与复用**　创建纯剪辑作品时可把剪辑要求传入 `prompt`，修改时用 `compose_episode` 的 `instruction` 传入反馈。OB 在本地识别图解大小、节奏、字幕位置等常见要求，结合工作台批注、正式成片，以及你在工作台亲手做的修改提出建议，例如移动字幕、选定节奏版本或撤销某次修改。词表之外的要求，由 Agent 把可重复使用的部分归纳成一句做法，随 `learning` 反馈的 `rules` 交给 OB，原话不保存。点击 Studio 顶栏的「剪辑偏好」选择仅本作品或同类作品，也可停用、暂停，或清空本作品乃至全部作品的学习记录。确认后，未指定的知识舞台大小、精剪节奏和品牌字幕位置可自动补齐。本次明确参数优先，注明仅限本次的要求不会被记住。

连续三条同类作品做法一致，且至少一条出自你的要求或手动修改时，这个做法会自动采用并注明来源，你可以停用或确认为长期偏好。已确认的偏好连续两条作品被你改掉后会暂停套用，由你决定继续使用还是停用。「创作者档案」记录账号定位、常发平台、品牌包装和常用规格，新作品直接带上，并附上已完成作品常见的画幅、时长、字幕和平台。记录过发布数据后，效果好的蓝图排在前面，效果明显偏弱的自动做法不再套用。

正式导出会把可复用的节奏与图解布局存入本机蓝图库，按内容去重。试播、原始素材、字幕原文和自定义代码不会随蓝图共享。新建同类作品或读取 `get_plan` 可看到建议和近期蓝图。旧版可用「整理当前成片」补录。清空学习记录会保留已确认偏好与蓝图，蓝图可从全局资源库删除。[使用说明](plugins/cindy/manual/workflow/references/edit-learning.md)

> 第一版捡票的动作自然，第二版抬眼的表情更好。把这两段接起来，保留原声，先给我看一版。

不需要先重拍：Agent 先查两版原片的动作和视线标记，另存试剪预览且保留全部原片。从任意短剧分集或首页进入**视频 Studio**，在同一套 **5 层导出对齐画布**（画面裁切/留白 → 画中画与叠层 → 透明代码动效 → 要点弹卡 → 智能避让字幕）上微调切点、配乐、口播和字幕。

左侧可按素材名、镜号或场景搜索，切换网格与列表视图；双击素材卡片直接插入到播放头，也可直接拖到时间线任意位置或配乐/字幕轨。时间线支持 `Q`（裁左并自动前移）、`W`（裁右）、`S` / `⌘B`（分割）和 `B`（剃刀点切）快剪，预览区可按 `\` 一键切换原片对比。右侧通栏检查器随选中片段或轨道自动切换，并带可视化字幕预设卡；Agent 调整时间线后会在画面轨标出改动片段，支持逐段跳转查看、单段一键回退或整批撤销。拖动侧栏边缘可调节宽度，双击还原。

剪完才发现素材是压缩过的转存版，不必重剪。在左侧素材卡片上点「替换原片」选择原始文件，或让 Agent 用 `cutPlan:{op:"relink",id,source}` 处理。OB 先用原声核对两份文件是同一次录制，并算出原片多出的开头，再把所有片段改绑到新文件。剪辑点、字幕和动效保留，旧文件留在素材库，可撤销。对不上时不改动时间线，并说明原因。重新导出后即是原片画质。

在右侧「版本」中，点卡片右上角的垃圾桶可移除单个版本，也可用「批量选择」一次处理多个版本。确认后可在「回收站」中单个或批量恢复。导出文件仍保存在本机，原素材与时间线保持不变。

**音乐 MV 工坊**默认跟随当前时间线画幅。可在「画幅比例」选择横屏、竖屏或方形。若画幅不同，应用前会提示可能的裁切或留边。点「生成 MV 方案」查看每版的时长和剪辑说明。点「一键批量渲染 MV」后，可在右侧「版本」中播放视频，当前时间线保持不变。默认只有放不下完整旁白的候选版会省略原旁白。若每一版都需要旁白，请选「保留完整旁白」，再根据方案时长调整片长。

[![视频 Studio 中的《末班车》示例，七段画面下方显示配乐波形和字幕轨](.github/readme/studio.webp)](.github/readme/studio.webp)

| 按文稿删停顿与重录 | 给短片加 1080p 代码动效与片头 |
| --- | --- |
| [![在文稿栏按句试听并勾选要删除的对白](.github/readme/transcript.webp)](.github/readme/transcript.webp) | [![添加动效窗口中预览琥珀色片头、修改标题和插入位置](.github/readme/motion.webp)](.github/readme/motion.webp) |
| 试听原声、勾选要删的句子，一键同步剪掉画面与声音（单步可撤销）。 | 12 套内置动效母版与沙箱自定义 HTML，预览无误后直接插入时间线。 |

正式合成后，成片 MP4 和 SRT 字幕保存在作品目录 `04-交付/E001/`（自由剪辑在工程交付区），同时支持导出 **FCPXML、OpenTimelineIO (OTIO) 或剪映草稿** 供专业软件继续精修。

## 多平台发布与复盘

成片做好后，不需要手动切画幅、重做封面或到处复制文案。短剧「成片」页、视频 Studio 顶栏 **「发布」** 按钮、首页作品卡片和 Agent 工具 `compose_episode(action="publish")` 共用同一套发布体系：

[![OpenBacklot 多平台发布与发行包界面，支持 10 个国内与出海平台、大字海报封面以及重生成封面、重做与删除操作](.github/readme/publish.webp)](.github/readme/publish.webp)

### 1. 一键生成多平台独立发行包

覆盖 **国内（抖音、小红书、微信视频号、B站、快手）** 与 **出海（TikTok、YouTube Shorts、YouTube 横屏、Instagram Reels、X）** 共 10 个平台。自由剪辑工程支持直接打包已导出成片或已导入原片。

每个发行包独立落在 `04-交付/发布包/`，原母版视频始终不动：
- **平台适配视频**：默认零损耗复用母版；开启 `adapt=true` 时用本机 FFmpeg 按平台画幅补黑边或居中裁切转码。
- **自动大字海报封面**：按平台比例抽帧，并通过离线无头 Chrome 叠加海报排版（支持 **短剧海报 / 小红书杂志卡 / 高能反转 / 分屏防遮脸 / 电影质感 / 纯抽帧原图**，支持 `coverPlacement` 位置控制与隐藏角标，无 Chrome 自动降级纯抽帧）。
- **随片字幕、文案与规格预检**：自动生成 `subtitles.srt`、`COPY.txt`、`publish.json`，逐项核对时长、画幅、体积、标题/正文/标签字数和 AI 生成内容声明。
- **封面重生成、重做与安全删除**：
  - 点击封面缩略图或 **「重生成封面…」**，可随机换一帧、指定抽帧秒数或换海报样式与标题，原位刷新不换包号；
  - 点 **「重做…」** 自动带入原配置修改并替换旧包（旧包若已关联进行中或已发布记录则自动保留台账）；
  - 点 **「删除」** 清理无活跃台账的发行包及本地目录，已发布或进行中记录受保护拦截。

### 2. 三条解耦投递通道（不静默外发、不绕过验证码）

| 通道 | 适用平台 | 工作方式与安全边界 |
| --- | --- | --- |
| **本地发行包（`local_pack`）** | 全部 10 平台 | 工作台一键复制文案、打开目录、直达创作者后台，你手动上传后回填链接。 |
| **本机浏览器草稿箱（`browser_draft`）** | 小红书 / 微信视频号 / 抖音首选 | 优先配合本地开源的 [OB 浏览器发布助手扩展](extensions/publish-companion/README.md)（工作台点「浏览器助手填表」或打开 Agent 签发的 15 分钟单包 `127.0.0.1` 桥接链接，在日常已登录 Chrome/Edge 中直接分块注入视频/封面并自动填满表单）；未装扩展时也可由 Agent 操作浏览器（Playwright MCP 走工作区 `stage_upload`，私有目录沙箱浏览器走「拖入视频 → 自动填表」）。**全程不绕过登录/验证码，强制停在最终“发布”按钮前。** |
| **外部发布 MCP（`mcp_relay`）** | B站 / 快手 / YouTube / TikTok / Instagram / X 或矩阵定时 | 兼容 AiToEarn 等外部发布 MCP。须先开启 `capability="publish"` 外发授权并附用户确认；采用幂等 `operationId` 与防重锁，抖音支持两步扫码接力，超时结果不明记为 `unknown` 先回查再行动。 |

### 3. 全作品发布矩阵与发后复盘闭环

- **跨集发布矩阵**：在工作台展开「全作品发布矩阵」（或调 `publish.mode="matrix"`），一屏查看所有分集/工程 × 各平台的打包、草稿、发布状态与总播放量。
- **复盘沉淀为创作偏好**：对已发布作品点击 **「数据复盘…」**，录入播放、点赞、完播率、流失秒数、评论反馈和下集结论；勾选沉淀后直接写入本作品 `creative_preferences`，下一集写稿、分镜和审片自动沿用。[完整发布手册](plugins/cindy/manual/workflow/references/publish.md)

## 不止短剧：支持的主流创作场景

| 创作场景 | 一句话怎么开拍 | 核心能力 |
| --- | --- | --- |
| **AI 短剧 & 漫剧** | “新建短剧《末班车》，先出剧本和分镜，用联合导演模式推进” | 剧本/设定/分镜版本控制、角色与场景锚点、3D 白模预演、多档成本账本、整片盲看与跨集续拍 |
| **口播精剪与插图** | “删掉重录和长停顿，保留自然语气，讲到产品时插图加高亮字幕” | 本机 Whisper 听写、按文稿勾选剪音画、荧光逐词高亮与要点弹卡 |
| **品牌宣传片 & UA 广告** | “按这段卖点文案做一条 15 秒竖屏品牌宣传片，带节奏字幕和配音” | 品牌片/广告一键编排、19 种转场、14 种零素材特效、24 层画中画与开放资产库（`.cube` LUT / 贴纸 / 预设） |
| **代码动效 & 透明叠层** | “把手机短信特写做成 1080p 代码动效，再给实拍镜头叠来电浮窗” | 13 套 Schema 动效母版（含分屏科普 `knowledge_stage` 放大镜/对比/要点清单）+ 离线沙箱 `custom_html`、音频节拍驱动、透明叠层无缝防黑闪与后台批量更新、单张切点联系表（`contact_sheet`）与人声/配乐混音诊断（`mix_audit`） |
| **音乐 MV & 歌词卡点** | “分析这首歌，副歌第一拍切站台全景，加逐词卡点歌词” | 本机节拍/段落分析、多款逐词歌词动效、清晰卡点与原速分屏、本地配乐试听 |
| **拉片改编 & 多语本地化** | “拆解这条参考片的戏剧结构，派生两个改编分支，并出英/日字幕清单” | 1 对 N 参考片拉片改编（参考片不入库）、模板 Remix 与 `.ob.zip` 脱敏分享包、多语字幕与配音清单 |

<details>
<summary>展开查看：视频 Studio 进阶剪辑、歌词卡点、数字人、控制台管理与本机识别配置</summary>

- **控制台管理与 5 种界面语言**　支持简体中文、繁體中文、English、日本語和 한국어（顶栏或 Studio 侧栏地球图标切换，保留原稿语言）。项目设置支持智能试拍选镜、模型与外发授权管理，以及工作区缓存盘点与安全清理（原片与已采纳版本始终受保护）。
- **口播精剪**　在纯剪辑项目里让 Agent 先听原声、看波形与预看拼缝，再剪掉半句和重录。`listen` 支持拼接慢放、查静音、输出 RMS dBFS 能量包络并定位原片，`seam` 支持任意区间与剪前多段拼接的轻量音画预览；`speech_edit` 先预检，再把音画删减、字幕改字/调时与动效跟随一次保存、一起撤销（动效层纯平移/截短直接复用已渲染 `.mov` 免重渲）。用 `knowledge_stage` 的 `host_compare` 和 `host_note` 在人物上方展示双图或提示。[调用示例](plugins/cindy/manual/workflow/references/edit-speech.md)
- **品牌宣传片、定时旁白与智能避让字幕**　在自由剪辑打开「品牌宣传片」填文案与配图即可自动编排；在「文稿 → 配音旁白」可粘贴口播或导入 SRT 并自动压低背景音乐；「智能避让字幕」自动避开画面主体并高亮重点词。[宣传片与旁白指南](plugins/cindy/manual/workflow/references/edit-promo.md)
- **参考片切点**　剪辑和拉片改编均可测量 10 分钟以内视频的硬切。`cutTiming: "pts-us"` 表示按原片帧时间向下取到微秒，定位时保留秒数的全部小数位。`cutCandidates` 单列疑似跳切，供看画面复核，不计入镜头数或蓝图。Studio 旧记录用 `{op:"reference", path, refresh:true}` 重测，保留已有观察。
- **进阶剪辑、MV / 广告 Studio 与资产库**　支持音频对齐机位、自动切镜与相似画面检索、参考片节奏提取并存为 `Blueprint.md`、配乐自动踩小节线对齐片长、绿幕抠像体检与换背景，以及 24 层画中画、关键帧运镜、变速曲线与开放资产库（`ob-asset/v1`）。侧栏「全局资源库」同页列出内置预设和你收藏的跨作品素材，另带 49 个本机合成的内置音效和 8 首内置配乐（含古风、抒情钢琴、轻快等风格），无需下载。Agent 可只读查看并在配乐、配音效时引用。[剪辑命令](plugins/cindy/manual/workflow/references/edit.md) · [MV 与广告工作台](plugins/cindy/manual/workflow/references/edit-mv-ad.md) · [开放资产库](plugins/cindy/manual/workflow/references/edit-library.md)
- **智能歌词卡点与原速分屏**　导入歌曲或有声视频可自动逐词识别或导入 TXT/LRC 校时，支持逐词弹出/放大/卡拉 OK 等动效，以及带原字幕画面重构的「清晰卡点」和「原速分屏」（适用于 96 秒内有声视频，保留原片）。
- **授权数字人问答（仅限个人或研究用途）**　使用本人授权的声画样本制作单人讲解或双人问答，需在 Apple Silicon Mac（macOS 15+）另装独立本地引擎，禁止商用。[数字人说明](plugins/cindy/manual/workflow/references/avatar.md)
- **本机工具与语音识别引擎**　Cindy 已内置 Node.js；FFmpeg/ffprobe、Whisper（Apple Silicon macOS 14+ / Windows x64 自动安装，支持 Tiny 至 Large-v3）及可选加速后端（MLX Whisper / faster-whisper / WhisperX 与说话人分离）均可在「Agent 与媒体工具」按需检测和配置。

</details>

## 本地资源包与可 Remix 工程包

OB 用纯文件、零代码执行的方式沉淀可复用创作资产，不用改核心代码就能扩展素材与样板：

- **本地资源包（`.obpack.zip`）**：统一打包音效/配乐/参考图、离线沙箱 HTML 动效模板（安装后可直接传 `template: "pack:<id>"`）、`Blueprint.md` 节奏蓝图与字幕样式预设。可在工作台「全局资源库 → 导入资源包 / 导出资源包」、MCP `manage_project(action="asset_packs")` 或 CLI 导入：
  ```sh
  node bin/openbacklot.js pack import ./my-pack.obpack.zip
  node bin/openbacklot.js pack list
  ```
- **可分享/Remix 工程包（`.obproj.zip`）**：一键把短剧作品或样板导出为脱敏工程包（自动剥离凭据、授权记录、模型路由和本机绝对路径），导入后自动进入首页「短剧样板」预览或一键 Remix：
  ```sh
  node bin/openbacklot.js example export ~/OpenBacklot/末班车 ./last-tram.obproj.zip
  node bin/openbacklot.js example import ./last-tram.obproj.zip
  ```

### 按句选剪、稳定取景与交付核对

通过 `compose_episode` 调用，以下选项均可省略。

- 口播精剪用 `action="oral_cut"`，先传 `oral={mode:"read",section:"sentences",sourceId:"v1"}`，再带上同一 `sessionId` 和最新 `revision`，传 `oral={mode:"revise",keepSentences:{sourceId:"v1",ids:[1,3]}}`。编号按原片转写段排列，保留原顺序，剪掉该原片其他内容。已有手动删除或保护区间时先核对。修改转写后重新读取编号。
- 纯剪辑用 `action="edit"`。10 秒内的视频片段设 `fit:"crop"`，在 `fx.follow` 的归一化框 `{x,y,w,h}` 里加 `steady:true`。目标在安全区内时取景不动，框放不下或跟踪中断时提示复核。
- 正式导出后可传 `cutPlan={op:"bundle",title:"样片",delivery:{width:1080,height:1920,fps:30,duration:30,maxMB:20}}`，另可填 `maxSeconds`、`lufs`、`maxTruePeakDb`。在 `bundle.check.delivery` 与 `deliveryChecks` 查看结果和逐项实测值，渠道规格仍单独判定。MB 按百万字节计。

## 从源码运行

需要 **Node.js 22.13 或更高版本**（零第三方 npm 依赖）。在项目根目录运行以下命令，在浏览器打开终端打印的一次性链接即可进入工作台：

```sh
node bin/openbacklot.js web
```

## 接入其他 Agent

可将 Claude Code、Codex、Cursor、OpenCode、OpenClaw、Hermes、Antigravity 或任意支持 stdio 的 MCP 客户端接入本机 OpenBacklot 工作区。

### 方式一：通过 Skills CLI 自动接入（推荐）

先安装仓库自带的[接入引导 Skill](skills/openbacklot/SKILL.md)：

```sh
npx skills add dboy1981/OpenBacklot --skill openbacklot
```

然后在你的 Agent 客户端里直接发一句：

> 帮我安装并接入 OpenBacklot。

Agent 会检查 Node.js 22.13+、将仓库克隆到长期保留目录、写入 MCP 配置并运行 `host doctor` 自检。完成后**重启或新开会话**即可使用 `openbacklot` MCP 工具。

### 方式二：手动从源码接入

先将仓库克隆到长期保留的目录（MCP 配置会记录 `bin/openbacklot.js` 的绝对路径），以 Claude Code 为例先预览再写入：

```sh
git clone --depth 1 https://github.com/dboy1981/OpenBacklot.git ~/.local/share/openbacklot
cd ~/.local/share/openbacklot
node bin/openbacklot.js host setup claude-code --dry-run
node bin/openbacklot.js host setup claude-code
node bin/openbacklot.js host doctor
```

可将 `claude-code` 替换为 `codex`、`cursor`、`opencode`、`openclaw`、`hermes` 或 `antigravity`。`host setup` 会自动备份原配置为 `.bak`，不改动已有技能；撤销凭据运行 `node bin/openbacklot.js host revoke <客户端名>`。接入其他 stdio MCP 客户端请运行 `node bin/openbacklot.js host add my-agent`。

### MCP Resources 与开放扩展能力

- **内置技能与作品快照**。源码与两种安装包都提供 `openbacklot://skills/catalog`，按用途和授权范围选择，再读对应的 `openbacklot://skills/{slug}`。可选 `setup`, `adaptation`, `web-motion`, `publish`, `motion-comic`, `short-drama`, `dance`, `commercial-ad`, `preflight-audit`, `hook-doctor`, `ppt`。开场与集尾诊断只给建议。只读作品快照见 `openbacklot://project/{projectId}/snapshot`。Cindy 可查 `workflow/references/skills.md`。
- **舞蹈复刻（`dance`）**。把舞蹈视频和角色图拆成动作片段，再把生成的几段接成一条，看不出跳动。纯剪辑作品用 `cutPlan:{op:"join",id,compareId,offsetSeconds:-9.1}` 找两段重叠处最合适的接点，附对照图。加 `pick:1` 接成新素材，自动对齐人物大小、位置和颜色，原片不动。短剧同一镜头的两版用 `inspect_review_media`，传 `evidence:"seam"` 和 `compareMediaId`，再把 `spliceTakes` 交给 `localRepair`。只支持单人和干净背景，看不准会直接说明。没有大头照时由 Agent 按角色图生成一张，减少转身和遮脸时的脸部变形。想换场景用 `{op:"backdrop",id,background}` 看对照图，加 `apply:true` 在本机处理整段，保留影子和原声，适用于单人、纯色背景。生成舞蹈画面需要支持动作参考视频的模型。
- **单独剪音频**。调用 `manage_project`，传 `action="audio_edit"`、输出绝对路径 `path`（MP3、WAV、FLAC、M4A 或 AAC）和 `options`，无需新建项目。例子 `{"src":"<音频绝对路径>","trim":[10,50],"cuts":[[20,25]],"audio":{"denoise":true,"volume":0.9,"fadeIn":0.5,"fadeOut":1}}` 会保留原录音第 10 至 50 秒，删去原录音第 20 至 25 秒，得到约 35 秒。用 `splice:[{src,start,end}]` 拼接，或用 `clips:[{src,trim,speed,audio}]` 加 `audio.bgm:{src,volume}` 和 `sfx:[{src,at,volume}]` 混音。所有输入都用绝对路径。可先用 `options.dryRun=true` 预检。导出重新编码为 48 kHz 双声道，保护输入原件，验证成功后替换同名成品。
- **PPT 演示与配音讲解视频（`manage_project(action="ppt")`）**。基于锁版本同步的 OB-Nano 零依赖 PPT 内核（`packages/media/nano/pptx.js`），支持通用商业/工作汇报（直接传 `options.deck` / `options.deckPath`，无需新建影视作品）、解析已有 `.pptx`，以及一键把 OpenBacklot 作品的大纲、角色定妆照与分镜首帧导出为原生可编辑 `.pptx`、交互式 `.html` 或带配音 `.mp4` 讲解视频。
- **管理动效**。在 Studio 的「动效 → 时间线动效」按段或叠层查看，点「定位」跳到对应画面。有源参数的片段可点「编辑」。在「复用动效片段」点 ＋ 可再次插入，同一个素材无论用了几次都只列一次。「字幕与弹卡」控制文字效果，「节奏蓝图」套用镜头顺序和时长。
- **全局资源库动效**。在 Studio 的「动效 → 开放资源库」选「调整参数」或直接应用。26 个内置透明动效包括花字、指标增长卡、分步高亮清单、弹幕、消息通知条和转场遮罩。Agent 用 `get_media(projectId,scope="library",query="清单")` 查参数，纯剪辑项目用 `cutPlan={op:"library",action:"apply",id:"builtin-step-list",params:{items:["拍摄","调色","导出"]}}` 叠加，后续可按返回的 `library.applied.overlayId` 修改原层。
- **离线 Lottie 贴纸**。在工作台资源库点「导入资源包」，选择[可选播放器包](resources/runtime-lottie-light.obpack.zip)（[lottie-web](https://github.com/airbnb/lottie-web) 5.13.0 light，MIT）。在视频 Studio 的开放资源库导入自包含矢量 JSON（界面上限 3 MiB），点「应用到时间线」。也可用 `cutPlan={op:"library",action:"import",kind:"sticker",id:"logo",filePath:"/绝对路径/logo.json"}` 导入本机文件（上限 8 MiB），再用 `{op:"motion",action:"add",template:"pack:logo",start:1,lottie:{scale:0.3,x:0.7,y:0.3}}` 添加透明层。需要本机 Chrome。表达式会被忽略，图片、音频、外部字体与分段文件请先转为独立矢量动画。
- **动效预检**。在纯剪项目用 `compose_episode(action="edit", projectId, episode=1, revision, cutPlan={op:"motion", action:"preflight", clip:1})` 检查首个动效片段。Chrome 本机取样，返回手机联看图和诊断，不改时间线。默认在渲染时尝试安全排版修正，可传 `autoFix:"off"` 保持原样。导出后用 `cutPlan={op:"contact_sheet",mode:"mobile_readability"}` 检查 360px 画面，可传 `deliveryProfile` 或 `showSafeArea:false`。
- **可复用与可协作资产**：支持参数化模板 Remix、自动脱敏（剥离凭据/本机路径/废弃候选）的 `.ob.zip` 分享包、6 维创作预设、零依赖 SVG 资产-镜头血缘图与只读「导览模式」。

### Glama MCP 目录

OpenBacklot 已收录至 [Glama MCP 目录](https://glama.ai/mcp/servers/dboy1981/OpenBacklot)：

- 在 [Glama](https://glama.ai/mcp/servers/dboy1981/OpenBacklot) 上浏览工具清单并查看质量评分
- 使用 [Glama MCP Inspector](https://glama.ai/mcp/inspector) 在线查看和调试 MCP 服务

## 文件、模型与授权

- **本地优先存储**：每部作品默认保存在 `~/OpenBacklot/` 下的独立文件夹。备份时连同隐藏目录 `.openbacklot/` 一起复制，完整保留版本历史、任务与发布台账。
- **显式外发授权**：出图、出片、配音、审片与外部发布工具均可在「Agent 与媒体工具」或单部作品设置中配置。**调用云端模型或第三方发布服务可能产生费用，向外部发送剧本、参考图或成片前需要你的显式授权；开启「仅本机模式」时自动阻断外发。**
- **本机媒体依赖**：抽帧、转码和合成需要 FFmpeg 与 ffprobe（可运行 `node bin/openbacklot.js host doctor` 检查）；大字海报封面、代码动效与特效字幕复用本机 Chrome 或 Chromium 离线渲染。

## 构建与测试

准备好 Node.js 22.13+、zip、FFmpeg 和 ffprobe。完整测试会校验两个平台的安装包，请按顺序执行：

```sh
npm run build:cindy -- --no-bump
npm run build:deepseek
npm test -- --test-concurrency=2
```

构建产物分别位于 `plugins/cindy/openbacklot-<版本号>.cindy` 与 `dist/dsh-plugin-openbacklot-<版本号>.zip`。参与协作或查看代码审查规范请参阅[贡献指南](CONTRIBUTING.zh-CN.md)。

## 许可证

OpenBacklot 源码采用 [MIT 许可证](LICENSE)。随包附有 [whisper.cpp](packages/media/runtime/whisper-cpp-LICENSE) 和 [Whisper](packages/media/runtime/whisper-LICENSE) 各自的许可声明；另行下载的模型和工具遵循各自的使用条款。可选数字人引擎仅限个人或研究用途，需获得本人授权。
