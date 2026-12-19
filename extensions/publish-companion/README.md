# OpenBacklot Publish Companion (Chrome / Edge Extension)

本地开源的 OpenBacklot 浏览器发布助手扩展（Manifest V3，零第三方依赖，仅连接本机 `127.0.0.1` / `localhost`）。

## 它解决什么问题？

- **彻底绕开所有 Agent 浏览器上传目录沙箱**（Cindy `cindy_browser`、OpenClaw、Playwright MCP 等），直接用扩展权限从本机 OB 服务分块流式读取单个发行包的视频与封面注入创作者后台上传框。
- **直接复用你日常浏览器的已登录状态**：无需在隔离浏览器里反复扫码登录抖音、小红书、微信视频号、B站、快手、TikTok、YouTube Studio、Instagram 或 X。
- **自动填好整张表单并强制停在最终发布按钮前**：视频、标题、正文与 `#话题`、封面、AI 生成声明自动填入，绝不自动点击最终「发布」。

## 1 分钟加载安装（Chrome / Edge / Brave / Arc）

1. 打开 `chrome://extensions`（Edge 打开 `edge://extensions`）。
2. 开启右上角「开发者模式（Developer mode）」。
3. 点击「加载已解压的扩展程序（Load unpacked）」，选择本目录 `extensions/publish-companion`。

## 使用方式

- **方式 A（工作台一键启动）**：在 OB 工作台「成片 → 多平台发布」或视频 Studio 发布抽屉里，点击任意发行包的 **「浏览器助手填表」**。
- **方式 B（任意 Agent 桥接链接）**：Cindy、Claude Code、Codex、Cursor、OpenCode、OpenClaw、DeepSeek 等预约 `browser_draft` 时会自动返回 `extensionBridge.bridgeUrl`（或主动调 `publish.mode="extension_handoff"`），在 Chrome / Edge 打开即可自动接管。
- **方式 C（扩展弹窗拉取）**：在已登录的创作者后台点击浏览器右上角 OB 扩展图标，直接选择本机待发任务一键注入，发布后也可在弹窗回填上线作品链接到 OB 台账。

## 安全边界

- **仅限回环地址**：扩展硬编码只允许连接 `http://127.0.0.1` / `http://localhost`。
- **单包短时票据**：OB 仅签发 15 分钟有效、绑定单个发行包（`obpb_*`）的隔离票据，扩展无法读取其他作品或调用其他 OB 接口，票据也绝不写入任何第三方站点 URL。
- **严格不自动发布**：所有平台适配器内置最终发布按钮拦截名单，绝不点击「发布 / 发表 / 立即投稿 / Post / Publish / Share」。
