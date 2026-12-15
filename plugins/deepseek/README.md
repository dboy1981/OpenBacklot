# OpenBacklot · 开放片场

Use DeepSeek Harness to write a script, plan shots, review takes, and edit existing footage. This bundle includes the OpenBacklot service and browser workbench.

## 在 DeepSeek Harness 中安装

1. 从 [GitHub Releases](https://github.com/dboy1981/OpenBacklot/releases/latest) 下载 `dsh-plugin-openbacklot-<版本号>.zip`，解压到本机长期保留的位置。打开「插件 → 添加插件 → 安装第三方插件」，选择本地目录，指向含有 `package.json` 和 `cordis.patch.yml` 的 `dsh-plugin-openbacklot` 文件夹。
2. 启用插件，打开一个支持 MCP 工具的标准会话。首次连接会为本机工作区登记独立的 `deepseek-harness` 凭据。
3. 在聊天里试用下面的指令。

> 用开放片场新建《末班车》，写一集一分钟的悬疑短剧。先把剧本作为候选稿交给我，给我工作台审核链接，暂时不生成图片和视频。

也可以说「打开开放片场工作台，给我本机链接」。在运行 Harness 的电脑上打开一次性链接。作品默认保存在 `~/OpenBacklot/`，同一用户、同一工作区的不同 Agent 可以接续处理。审核与选项通过浏览器或聊天回复完成。

在当前会话内推进制作时使用 `runner=chat`。剪辑和合成需要 FFmpeg 与 ffprobe。生成图像、视频和配音时要另接可用工具，按作品授权使用。Cindy 的内嵌卡片、后台派单和模型账户由 Cindy 提供。

## Install in DeepSeek Harness

Download `dsh-plugin-openbacklot-<version>.zip` from [GitHub Releases](https://github.com/dboy1981/OpenBacklot/releases/latest). Extract it to a permanent folder. In **Plugins → Add plugin**, choose the local `dsh-plugin-openbacklot` directory containing `package.json`. Enable it and start a standard chat with MCP tools available.

> Use OpenBacklot to open the local workbench and give me the link. List my projects before starting a new one.

Open the one-time link on the computer running Harness. Projects default to `~/OpenBacklot/`. Use the browser or chat for review and `runner=chat` for production plans. Rendering requires FFmpeg and ffprobe. Image and video generation require an authorized media provider.

## Local access

The first connection stores a local credential in `~/.openbacklot/hosts/deepseek-harness.token`. If you set `OPENBACKLOT_HOME`, the credential lives under that directory instead. Keep the token private. To disconnect, disable the plugin and run `node bin/openbacklot.js host revoke deepseek-harness` from the extracted directory. To reconnect after revocation, remove the revoked token file and enable the plugin again.

OpenBacklot is MIT licensed. Bundled Whisper notices are in `packages/media/runtime/`. Optional models have their own terms.
