---
name: openbacklot-publish
description: Multi-platform social & short-video publishing SOP for OpenBacklot (domestic CN + global platforms): local release packs, browser draft handoff (stop-before-publish), and external MCP relay (e.g. AiToEarn) with outbound authorization and reconciliation.
---

# OpenBacklot 多平台发布与发行包流程（国内 + 出海）

本 SOP 覆盖 OpenBacklot（OB）短剧成片与视频 Studio 导出成片向国内与海外短视频/社媒平台发布的全流程。
核心原则：**OB 在本机准备发行包并维护发布台账；对外投递按平台选择最稳妥的通道（本地发行包 / 本机浏览器半自动草稿箱 / 外部发布 MCP），绝不擅自静默外发或绕过验证码。**

仅做本地发行包时止于 prepare。草稿上传也会向平台发送素材。投递前核对目标账号、素材和已有授权，订单状态未知时按原记录回查。技能本身不授予发布权限。

## 1. 支持的平台与默认通道

调用 `compose_episode(action="publish", projectId, episode, publish={mode:"platforms"})` 查看实时规格目录：

- **国内（CN）**
  - `xiaohongshu`（小红书）、`wechat_channels`（微信视频号）：无公开服务端直发 API，默认走 `browser_draft`（本机浏览器草稿箱）或 `local_pack` 手动上传。
  - `douyin`（抖音）：默认 `browser_draft`；若接入 AiToEarn 等外部 MCP，则走手机扫码接力（`WaitingForUserAction`）。
  - `bilibili`（B站）、`kuaishou`（快手）：支持 `mcp_relay` 服务端直发，也支持 `browser_draft` / `local_pack`。
- **出海（GLOBAL）**
  - `tiktok`、`youtube_shorts`、`youtube`、`instagram_reels`、`x`：默认优先 `mcp_relay`（如 AiToEarn 国际站 MCP），未连接时无缝回退 `browser_draft` 或 `local_pack`。

## 2. 第一步：在本机生成发行包（不外发、零风控）

调用：

```json
{
  "action": "publish",
  "projectId": "<projectId>",
  "episode": 1,
  "publish": {
    "mode": "prepare",
    "platform": "douyin",
    "title": "可选，不传由 OB 根据剧本/作品自动拟定",
    "body": "可选",
    "tags": ["AI短剧", "悬疑"],
    "aiDisclosure": true,
    "adapt": false
  }
}
```

- OB 自动从已采纳成片（或指定 `mediaId` / Studio 最新成片与已导入原片）生成独立目录 `04-交付/发布包/.../`：
  - 视频文件（开启 `adapt=true` 时按目标平台画幅/编码转码适配，绝不修改原母版）
  - 自动按平台封面比例抽帧并叠加爆款大字海报排版生成 `cover.jpg`（支持 `coverStyle="drama_poster" | "editorial" | "bold_hook" | "cinematic" | "raw"` 及 `coverTitle` / `coverSubtitle` / `coverBadge`，无本机 Chrome 时自动回退为纯抽帧封面）
  - 随片字幕 `subtitles.srt`（若存在）
  - 机器可读清单 `publish.json` 与可直接复制的文案表 `COPY.txt`
- 支持对已有发行包进行维护：
  - **重新生成封面**（`publish.mode="regenerate_cover"`）：原位更新 `cover.jpg`（支持 `randomFrame=true` 随机换帧、指定 `coverAtSec`、自定义 `coverPath` 或切换 `coverStyle` / `coverTitle` / `coverSubtitle` / `coverBadge` / `coverAccent`），保留原 `packId` 与关联记录。
  - **重做发行包**（`publish.mode="prepare"` 附 `replacePackId`）：生成新包成功后自动清理未发布的旧发行包；若旧包已关联已发布或进行中记录，则保留旧包台账不覆盖。
  - **删除发行包**（`publish.mode="delete_pack"`）：安全删除发行包记录与本机发布包目录（绝不动原母版视频）；若关联已发布或进行中记录会被 `CONFLICT` 拦截保护。
- 支持通过 `publish.mode="matrix"` 查看整部作品跨集 × 全平台发布矩阵；发后可在 `publish.mode="record"` 中补充 `metrics`（播放量、完播率、流失秒数、评论摘要、下集优化结论）并传 `saveLessonToPreferences=true` 自动沉淀为作品创作偏好。
- 先核对返回的 `preflight`：若有阻断项（如时长超限、必填封面缺失、标题超长），先修正后重新打包。

## 3. 第二步：按通道投递

### 通道 A：`local_pack`（手动上传兜底）
- 直接告知用户本地发行包目录与文案，或提醒用户在工作台「成片 → 多平台发布」一键复制文案与打开目录。
- 用户手动发布后，用 `publish.mode="record"` 登记 `state="published"` 与 `workUrl`。

### 通道 B：`browser_draft`（本机浏览器半自动草稿箱，推荐用于小红书 / 视频号 / 抖音）
1. 调用 `compose_episode(action="publish", projectId, episode, publish={mode:"reserve", packId, channel:"browser_draft", operationId})`。返回结果会自动附带一次性 `extensionBridge.bridgeUrl`（15 分钟有效，也可随时调 `publish.mode="extension_handoff"` 单独签发）。
2. **首选：OB 本地浏览器发布助手扩展（跨所有 Agent 通杀、零沙箱限制、免重复扫码）**：
   - 将 `extensionBridge.bridgeUrl` 发给用户（或在工作台点「浏览器助手填表」），用户在日常已登录的 Chrome / Edge 打开后，本地扩展自动分块流式拉取本机视频与封面注入上传框，填完标题、正文、`#话题` 与 AI 声明，并强制停在最终「发布」按钮前；未安装扩展时该页会自动显示 1 分钟本地加载目录（`extensions/publish-companion`）与复制兜底。
3. **备选：Agent 直接操作浏览器时的三层上传策略（`browserHandoff.uploadStrategy`）**：
   - **① 直接上传（Chrome DevTools MCP / Puppeteer MCP / 已放行 `~/OpenBacklot` 的 Playwright MCP）**：直接将 `browserHandoff.fields.videoPath`（及 `coverPath`）传给浏览器上传控件。
   - **② 工作区零拷贝暂存（Claude Code / Codex / Cursor / OpenCode / Hermes / Antigravity 挂载默认 `@playwright/mcp`）**：若 Playwright MCP 拒绝读取工作区外的 `~/OpenBacklot/...`，调用 `compose_episode(action="publish", projectId, episode, publish={mode:"stage_upload", packId, targetDir:"<当前已授权工作区绝对目录>"})` 将本发行包零拷贝暂存到 `<workspace>/.ob-publish-stage/<packId>/`，完成上传后**立即**调用 `publish={mode:"unstage_upload", packId, stageDir}` 清理。**`stage_upload` 严禁指向宿主/浏览器私有目录（如 `Library/Application Support/Cindy`、`.openclaw`、`media/inbound`）**，服务端会以 `FORBIDDEN` 拦截。
   - **③ 两阶段接力自动填表（Cindy `cindy_browser` / 未配置白名单的 OpenClaw）**：若宿主浏览器将上传路径严格锁定在其私有目录（如 `media/inbound`），**严禁复制到宿主私有目录绕过限制，也不要在这里放弃填表**！保持上传页聚焦，把 `browserHandoff.fields.packDir` 发给用户（或提示工作台点「打开目录」），仅将「把视频拖进当前浏览器上传框」一步交接给用户（Cindy 调 `request_input_handoff`）；用户拖入后页面进入发布表单页，Agent **立即接管并完成下方第 4 步自动填表**。
4. **自动填满整个创作者后台表单（按 `browserHandoff.formGuide.fieldOrder` 逐项填写）**：
   - 确认进入表单页（`uploadReadyCue`）后，依次自动填写：**标题**（严格符合平台字数上限）、**正文与 `#话题`**（按 `tagMode`：抖音/小红书/视频号逐个输入 `#话题` 并回车/点选下拉项转正式标签；B站/YouTube 填入独立标签栏并核对自制/分区）、**封面图**（受上传沙箱限制时提醒用户选入 `cover.jpg`）、**AI 生成内容声明开关**（`aiDisclosure=true` 时开启）。
5. **强制安全停止点**：
   - 如遇未登录、短信验证或任何 CAPTCHA/滑块校验，立即停止并交由用户人工完成，严禁绕过。
   - 填完后按 `formGuide.draftCue` 保存草稿或停在最终「`formGuide.neverClick`」按钮前，**切勿自动点击最终发布**！提醒用户检查画面、封面与文案后亲手点击发布。
6. 用户发布后，调用 `publish.mode="record"` 登记 `state="published"` 与 `workUrl`。

### 通道 C：`mcp_relay`（外部发布 MCP，如 AiToEarn，推荐用于 B站 / 快手 / YouTube / TikTok / Instagram / X / 矩阵定时）
1. **外发授权检查**：上传成片至第三方发布服务属于素材外发。若尚未授权，先告知用户目标服务（如 `mcp:aitoearn`），经明确同意后调用：
   `manage_project(action="grant_routing", projectId, grants=[{capability:"publish", provider:"mcp:aitoearn", allowed:true}], userConfirmation="...", operationId="...")`。
   若作品处于 `localOnly` 模式，禁止外发。
2. **先查平台与账号**：先调用外部 MCP 的平台与账号列表工具确认账号在线且当前站点支持该平台（多账号时请用户选定目标账号）。
3. **预约锁定（防重复发布）**：征得用户明确确认本次发布后，调用：
   `compose_episode(action="publish", projectId, episode, publish={mode:"reserve", packId, channel:"mcp_relay", provider:"mcp:aitoearn", accountId, accountName, userConfirmation, operationId})`。
   - 只有返回 `reserved=true` 时才允许向外部 MCP 提交一次。
   - 若返回 `CONFLICT`，说明同一版本在同平台同账号已有进行中或未知状态的记录，必须先回查原记录，严禁盲目重发。
4. **提交并记账**：
   - 按 `mcpAdapter.payload` 传参（注意话题作为 `#hashtag` 拼入 `body`，AI 生成声明按平台字段如 `is_aigc` / `containsSyntheticMedia` / `made_with_ai` 开启）。
   - 收到外部任务编号后立即调 `publish.mode="record"` 登记 `state="submitted"`（附 `externalFlowId` / `externalTaskId` / `externalRecordId`）。
   - **抖音扫码接力**：若进入待扫码状态，先查回记录编号再取二维码/短链与过期时间，登记 `state="awaiting_user"` 并将链接与二维码展示给用户扫码确认。
   - **超时或结果不明**：立即登记 `state="unknown"`，之后按原外部编号回查，严禁换账号或新建发布流重发。
   - 确认上线后登记 `state="published"` 与 `workUrl`；确认失败或取消则登记 `failed` / `cancelled`。
