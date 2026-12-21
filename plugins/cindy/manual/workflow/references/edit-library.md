# 开放资源库（`ob-asset/v1`：`op: "library"`）

支持跨作品共享库（`~/.openbacklot/library/packs/`）与单作品库（`剪辑/资源包/`），兼容行业通用开放标准：标准 Adobe **`.cube` 3D LUT 滤镜**、**贴纸/花字**（参数化 Web Motion HTML / 透明 PNG / WebP / SVG / Lottie JSON）、**光效/粒子叠层**（黑底 MP4/MOV/WebM + `screen/addition` 混合模式，或 Web Motion HTML）以及**特效组合预设包（`fx_preset`）**。

在纯剪辑项目中使用 `compose_episode(action="edit",episode=1,projectId,revision,cutPlan)`：

1. **检索与查看（只读）**：
   - `{op:"library",action:"list",kind?:"lut|sticker|overlay_fx|fx_preset",tag?:"mv",query?:"青橙"}`
   - `{op:"library",action:"get",id:"builtin-cyber-teal-lut"}`
2. **Agent 现场设计并入库（`action:"create"`）**：
   - 生成标准 `.cube` 3D LUT：`{op:"library",action:"create",kind:"lut",name:"暗夜赛博",tags:["mv","game_ad"],lutRecipe:{contrast:1.15,saturation:1.2,temperature:-0.08,shadowTint:[-0.08,0.03,0.14],highlightTint:[0.12,0.04,-0.08]}}`（也可直接传 `cubeText` 原文）。
   - 设计参数化透明花字/贴纸或粒子速度线：`{op:"library",action:"create",kind:"sticker|overlay_fx",name:"机甲爆点花字",html:"<!doctype html>...",params:{title:"大招就绪",accentColor:"#ff3b30"},defaults:{duration:2.5,blend:"screen"}}`（也可传安全 `svg` 或 `lottieJson`）。
   - 保存组合特效预设：`{op:"library",action:"create",kind:"fx_preset",name:"副歌爆点套包",fxPreset:{grade:"cyber_neon",lutId:"...",transitionIn:{type:"fadewhite",duration:0.28},speedCurve:{preset:"hero_time"},vfx:[{type:"flash_white"},{type:"shake"}]}}`。
3. **本地文件导入与安全 HTTPS 网络导入**：
   - 本地导入：`{op:"library",action:"import",filePath:"/abs/path/film.cube",kind?:"lut",name?:"电影胶片",tags:["mv"]}`（支持 `.cube/.png/.webp/.svg/.json/.html/.mp4/.mov/.webm`）。
   - 安全网络导入：`{op:"library",action:"import_url",url:"https://example.com/look.cube",name:"远端胶片",license:"CC0"}`（仅允许 `https://`，自动拦截内网/回环地址并校验格式与体积上限）。
4. **一键应用与从当前片段另存**：
   - 应用到时间线：`{op:"library",action:"apply",id:"builtin-cyber-teal-lut",intensity:0.85}`（`fx_preset` 可传 `clip:1` 或 `allClips:true`；`sticker`/`overlay_fx` 可传 `start/duration/params/blend/opacity/x/y/scale`）。
   - 将当前片段调好的特效+转场+变速+运镜+LUT 另存为预设：`{op:"library",action:"save_from_clip",clip:1,name:"我的高燃开场",tags:["game_ad"]}`。
   - 删除自定义包：`{op:"library",action:"remove",id:"...",kind:"lut",scope:"global|project"}`（内置包不可删除）。
5. **与 MV / 买量工坊联动**：
   - 调用 `op:"mv"` 或 `op:"ad"` 时可传 `lutId:"你的-lut-id"` 与 `lutIntensity:0.9`，批量生成的全部 MV / 买量变体自动套用该 `.cube` 3D LUT。
6. **内置包按场景取用**（新装即有，53 个资源包与 13 个蓝图；`action:"list"` 用 `tag` 或 `query` 筛选，如 `tag:"短剧"`、`query:"回忆"`、`query:"下雨"`）：
   - **滤镜（`lut`）**：短剧题材 `builtin-noir-cold-lut`（悬疑冷夜）、`builtin-ancient-ink-lut`（古风）、`builtin-sweet-cream-lut`（甜宠）、`builtin-urban-crisp-lut`（都市/口播）、`builtin-hk-retro-lut`（港风年代）、`builtin-horror-green-lut`（惊悚）、`builtin-wasteland-lut`（末世动作）；段落用途 `builtin-memory-sepia-lut`（回忆）、`builtin-moonlight-lut`（白天压成夜戏）、`builtin-mono-film-lut`（黑白）；其他 `builtin-japan-airy-lut`（Vlog）、`builtin-food-fresh-lut`（美食带货）、`builtin-black-gold-lut`（品牌质感）。`intensity` 即滤镜占比，0.9 表示九成滤镜效果。滤镜作用于整条时间线。
   - **花字（`sticker`）**：`builtin-name-lower-third`（人物介绍条，`name/title/side`）、`builtin-location-stamp`（时间地点，`text/sub`）、`builtin-episode-title`（分集标题，`episode/title`）、`builtin-to-be-continued`（片尾悬念，`text/sub`）、`builtin-shock-word`（情绪大字，`text/x/y`，建议 4 字以内）、`builtin-thought-bubble`（内心独白，`text/side`）、`builtin-follow-cta`（关注引导，`text`）、`builtin-price-tag`（到手价，`label/unit/price/original`）、`builtin-arrow-pointer`（箭头标注，`text/x/y/from`，`x/y` 为箭头尖端在画面中的 0–1 位置）。文案都通过 `params` 传入，颜色用 `accentColor`（`#rrggbb`）；不确定参数时先 `action:"get"` 看 `params` 默认值。
   - **氛围叠层（`overlay_fx`）**：天气 `builtin-snowfall`、`builtin-rain`（`density`，雨另有 `slant`）；光感 `builtin-light-leak`、`builtin-bokeh-dust`、`builtin-flare-sweep`（一次性横扫，约 1.6 秒）；情绪 `builtin-petals`、`builtin-hearts`、`builtin-embers`；质感 `builtin-film-grain`、`builtin-rec-viewfinder`（`label/info`）。循环类叠层单次最长 15 秒，更长的段落按 `start` 首尾相接多次应用。
   - **特效包（`fx_preset`）**：套在单个镜头上，用 `clip` 指定。`builtin-twist-sting-pack`（反转）、`builtin-fight-impact-pack`（打斗命中，含变速）、`builtin-flashback-pack`（回忆）、`builtin-heartbeat-slowmo-pack`（心动慢镜，含变速）、`builtin-cliffhanger-pack`（每集最后一镜，含变速）、`builtin-talk-emphasis-pack`（口播强调）、`builtin-beat-cut-pack`（卡点快切）、`builtin-vhs-retro-pack`、`builtin-mono-doc-pack`。含变速的包会改变该镜头时长，应用后重新核对字幕与配乐对位。带 `grade` 的包（`builtin-cinematic-open-pack`、`builtin-mv-drop-pack`、`builtin-ad-hook-pack`）会同时改掉整条时间线的调色，只想影响一个镜头时改用不带调色的包。
   - **蓝图**（`op:"blueprint"`）：`builtin:drama-episode-90s`（短剧单集）、`builtin:ecom-seeding-30s`（种草带货）、`builtin:knowledge-3points-60s`（知识科普）、`builtin:tutorial-3steps-40s`（教程）、`builtin:before-after-20s`（前后对比）、`builtin:vlog-visit-45s`（探店 Vlog）、`builtin:game-ad-15s`（游戏买量）、`builtin:mv-chorus-30s`（MV 副歌）。
   - 内置包是起点而非限制：没有合适的就按第 2 步现场设计一个并存入库。
7. **在工作台查看与维护**：
   - 内置包和保存到 `scope:"global"` 的资源包会显示在工作台侧栏「全局资源库」，与用户的音效、配乐、参考素材同页。用户可在那里移除自己的全局包，内置包只读。
   - 需要同时了解用户的共享媒体素材时，用 `get_media(projectId,scope="library")`，返回里的 `presets` 即这里的内置包、全局包和蓝图。

## 内置透明动效

用 `get_media(projectId,scope="library",query="清单")` 按需读取参数。也可搜花字、指标、弹幕、通知或转场遮罩。样例数字和消息须换成用户提供的内容。

- `builtin-growth-card` 的 from/to 为起止数字，unit 指定单位，decimals 为 0–3 位小数。色条显示动效进度。
- `builtin-step-list` 的 items 为 1–5 行文字。先用 `{op:"motion",action:"frame",template:"pack:builtin-step-list",params:{items:["取景","调色","导出"]},at:2.5}` 取帧，再用 `{op:"library",action:"apply",id:"builtin-step-list",start:2,duration:6,params:{items:["取景","调色","导出"]}}` 应用。拿到 library.applied.overlayId 后可用 `{op:"motion",action:"update",placement:"overlay",id:overlayId,params:{title:"流程"}}` 原位改标题。
- `builtin-notification` 传 sender/time/text，`builtin-danmaku` 传 messages（1–6 行）。`builtin-cut-wipe` 传 direction（left/right）及 accentColor/edgeColor，开始秒数为切点减去时长的一半，原剪辑不变。

## 离线 Lottie 贴纸

首次在工作台资源库导入 OB 源码 resources 目录下的 runtime-lottie-light.obpack.zip。自包含矢量 JSON 用 `{op:"library",action:"import",kind:"sticker",scope:"project",id:"logo",filePath:"/绝对路径/logo.json"}` 导入。用 `{op:"motion",action:"frame",template:"pack:logo",at:0.5,lottie:{scale:0.3,x:0.75,y:0.25}}` 看静帧，改用 action:"add" 和 start 添加透明叠层。x/y 是中心点比例。默认循环，loop:false 停在末帧。表达式会忽略，检查 diagnostics.lottieWarnings。需要 Chrome，图片、音频、外部字体与分段文件请先转为独立矢量动画。
