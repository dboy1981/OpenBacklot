# 专项工坊：音乐 MV 与买量广告

在纯剪辑项目中用 `compose_episode(action="edit",episode=1,projectId,revision,cutPlan)` 调用。可先用 `{op:"effects_catalog"}` 查询全部可用流派、模板与渠道参数。

## 1. 音乐 MV 专项（`op: "mv"`）

按歌曲真实段落结构（前奏 / 主歌 / 副歌 / 桥段 / 尾奏）与能量爆点（Drops）自动分配镜头时长、节拍切口、转场、曲线变速和 VFX，支持一键生成 1–3 版不同密度 MV。

1. **分析歌曲结构（只读）**：
   - `{op:"mv",action:"analyze",musicId?:"音频ID"}`
   - 返回 BPM、小节/拍长、段落起止时间、能量爆点列表与各视觉素材的高光峰值。
2. **生成 MV 方案（只读，返回剪辑说明，不生成视频）**：
   - `{op:"mv",action:"plan",preset:"kpop_performance|cyber_edm|cinematic_ballad|retro_film",cutDensity:"chill|normal|hyper",targetDuration:30,ratio:"9:16|16:9|1:1",includeLyrics:true,variants:3}`
   - 默认跟随原时间线画幅（`ratio:"auto"`），按重排前第一段的方向解析自动画幅。只有用户要求改画幅时才指定其他比例。核对每版 `ratio`，换画幅前说明裁切或留边风险。
   - 返回 1–3 套完整分镜与卡点方案（含每镜对应歌曲段落、爆点标记、转场、曲线变速与 VFX）。
   - 有独立旁白时，按每版实际时长 `duration` 核对。默认 `narrationMode:"auto"` 只在时长不足的候选中停用旁白和与其配套的字幕，返回 `narrationOmitted:true`，独立歌词保留。选 `"off"` 可让所有候选都不混入旁白。
   - 要求完整旁白时用 `narrationMode:"keep"`。若方案标有 `narrationConflict:true`，先增加片长再生成方案。应用或批量渲染时传入与方案相同的参数，避免改变混音选择。
3. **应用到时间线或批量渲染**：
   - 应用单版：`{op:"mv",action:"apply",preset:"...",variantIndex:0,...}`（原子提交，可撤销）。
   - 批量渲染候选：`{op:"mv",action:"render",preset:"...",variants:3,...}`，保留原时间线并后台渲染多版候选到输出列表。
4. **核对切点**：先试播进副歌的那个接点，再调主歌细节。画面里有跳跃、转身、闪光时，让动作最强的一刻落在重拍上，不要只对齐片段起点。

## 2. 买量广告工坊（`op: "ad"`）

按「黄金前 3 秒钩子 → 核心卖点展示 → 高潮爽点爆发 → 结尾转化 CTA + 品牌角标」四段式转化漏斗编排，支持渠道合规体检与 Hook × 节奏矩阵批量裂变（1–4 版 A/B/C/D 测试素材）。

1. **投放合规与前 3 秒钩子体检（只读）**：
   - `{op:"ad",action:"audit",template:"game_ua|ecommerce_promo|app_growth|brand_hype",platform:"douyin|tiktok|wechat|youtube|universal"}`
   - 返回总分、前 3 秒视觉冲击力评分、画幅/时长/配乐/品牌角标检查项与渠道安全区提示。
2. **生成裂变测试方案（默认只读）**：
   - `{op:"ad",action:"plan",template:"game_ua",platform:"douyin",targetDuration:15,variants:3,hookText:"开局一击清屏！",sellingPoints:["角色十连抽卡","技能全屏爆发","零氪福利"],ctaText:"立即下载 · 领十连抽",logoAssetId?:"图片素材ID",beatSync:true}`
   - 返回 1–4 套带测试假设的差异化买量脚本（高燃冲击开场 / 极限快切强节奏 / 英雄时刻慢放张力 / 清晰卖点转化），自动挂载安全区弹卡与圆形品牌角标层。
3. **应用或批量裂变渲染**：
   - 应用指定版本：`{op:"ad",action:"apply",...,variantIndex:0}`（原子提交，可撤销）。
   - 批量渲染 A/B/C/D 测试候选：`{op:"ad",action:"render",...,variants:3}`，后台逐版渲染出片供投放对比。
