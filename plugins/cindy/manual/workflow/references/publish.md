# 多平台发布与发行包（国内 + 出海）

通过 `compose_episode(action="publish", projectId, episode, publish={...})` 使用，同时支持短剧分集与视频 Studio 纯剪辑项目。完整说明也可读取 MCP 资源 `openbacklot://skills/publish`。

## 操作模式（`publish.mode`）

- `platforms`：查询国内（`douyin` / `xiaohongshu` / `wechat_channels` / `bilibili` / `kuaishou`）与海外（`tiktok` / `youtube_shorts` / `youtube` / `instagram_reels` / `x`）规格、封面风格（`drama_poster` / `editorial` / `bold_hook` / `split_bottom` / `cinematic` / `raw`）、排版位置（`coverPlacement: "auto"|"lower_third"|"bottom"|"top"`）与默认通道。
- `status`：读取当前集/作品的本地发行包、发布台账、外发授权与待核对（`unknown`）记录。
- `matrix`：汇总整部作品跨集 × 全平台发布状态与播放/点赞总览。
- `prepare`：在 `04-交付/发布包/` 生成独立发行包（视频、带大字标题/角标的平台比例海报封面、字幕、`publish.json`、`COPY.txt`）并执行规格预检；传 `adapt=true` 可本机 FFmpeg 转码适配画幅/编码而不改原母版；纯剪辑工程支持直接打包已导出成片或已导入视频原片；支持 `coverStyle` / `coverPlacement` / `coverTitle` / `coverSubtitle` / `coverBadge`（显式传 `""` 可隐藏角标，`split_bottom` 默认把标题置于底部安全区防遮挡分屏人像并隐藏顶部角标） / `coverAtSec`；重做已有包时可传 `replacePackId`（仅当旧包无进行中/已发布记录时替换删除）。
- `regenerate_cover`：为指定 `packId` 原位重新抽帧并渲染海报封面（支持 `randomFrame=true`、`coverAtSec`、`coverPath`、`coverStyle`、`coverPlacement`、`coverTitle`、`coverSubtitle`、`coverBadge`、`coverAccent`），保留原视频与发布记录。
- `delete_pack`：删除指定 `packId` 及其本地发布包目录（绝不动原母版视频）；若关联已发布或进行中记录则以 `CONFLICT` 拦截保护。
- `stage_upload` / `unstage_upload`：供 Playwright MCP 等限定在当前授权工作区目录的通用 Agent 使用，将单个发行包的视频/封面零拷贝暂存到 `<targetDir>/.ob-publish-stage/<packId>/` 供浏览器上传并在上传后立即清理。服务端硬拦截宿主/浏览器私有目录（如 `Library/Application Support/Cindy`、`.openclaw`、`media/inbound`）及系统敏感目录，严禁用于绕过宿主沙箱。
- `extension_handoff`：为指定 `packId` 签发 15 分钟有效的单包本地桥接链接（`bridgeUrl`，仅限 `127.0.0.1`），供用户在已安装 **OB 本地浏览器发布助手扩展**（`extensions/publish-companion`）的日常 Chrome/Edge 中直接分块注入视频、封面并自动填满创作者后台表单（绝不自动点击最终发布）。
- `reserve`：预约发布槽位（必须带幂等 `operationId`）：
  - `channel="local_pack"`：登记本地手动发行包。
  - `channel="browser_draft"`：小红书 / 视频号 / 抖音首选。自动返回 `extensionBridge.bridgeUrl`（优先交给用户在装有 OB 发布助手扩展的日常 Chrome/Edge 一键注入视频与表单，免去浏览器沙箱与重复扫码）以及带平台 `formGuide` 与 `uploadStrategy` 的 `browserHandoff`；若用户未安装扩展而由 Agent 操作浏览器且被私有目录（如 `media/inbound`）拦截，严禁复制到内部目录绕过，改为聚焦上传页请用户拖入视频后立即按 `formGuide` 自动填满表单，**强制停在最终「发布」按钮前（或存草稿），遇到登录/验证码立即交由用户人工处理**。
  - `channel="mcp_relay"`：B站 / 快手 / YouTube / TikTok / Instagram / X 或矩阵定时发布首选（兼容 AiToEarn MCP 等）。需先取得 `capability="publish"` 对应 `provider` 的外发授权（`manage_project(action="grant_routing")`），并附用户确认原话 `userConfirmation`。
- `record`：回写外部发布状态（`submitted` / `awaiting_user` / `unknown` / `published` / `failed` / `cancelled`）、外部编号、抖音扫码接力信息（`handoff`）、上线链接（`workUrl`）以及发后复盘数据（`metrics: {views, likes, completionRate, dropOffSec, commentsSummary, lesson}`）；传 `saveLessonToPreferences=true` 可直接将复盘结论沉淀为本作品创作偏好供后续分集复用。超时结果不明一律先记 `unknown` 并按原编号回查，严禁重复提交。
