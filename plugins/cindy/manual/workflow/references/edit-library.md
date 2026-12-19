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
6. **在工作台查看与维护**：
   - 内置包和保存到 `scope:"global"` 的资源包会显示在工作台侧栏「全局资源库」，与用户的音效、配乐、参考素材同页。用户可在那里移除自己的全局包，内置包只读。
   - 需要同时了解用户的共享媒体素材时，用 `get_media(scope="library")`，返回里的 `presets` 即这里的内置包、全局包和蓝图。
