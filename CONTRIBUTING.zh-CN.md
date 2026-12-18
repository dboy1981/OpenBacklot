# 参与 OpenBacklot 贡献

[English](CONTRIBUTING.md)

感谢你参与 OpenBacklot 的开发与改进。本文说明外部贡献者与内部开发者的协作流程、本地验证方式以及 Pull Request 规范。

## 协作流程

主分支 `main` 已启用 Ruleset 保护：向 `main` 合入代码需要通过 `Test and package` CI 检查并获得至少 1 次人工审批（Approve）。版本号升级与推送 `vX.Y.Z` 发布标签由维护者统一操作。

### 外部开发者（Fork + PR）

1. 在 GitHub 上将 `dboy1981/OpenBacklot` Fork 到自己的账号并克隆到本地。
2. 添加上游仓库，并基于最新的 `main` 创建功能或修复分支：
   ```sh
   git remote add upstream https://github.com/dboy1981/OpenBacklot.git
   git fetch upstream main
   git checkout -b feat/your-topic upstream/main
   ```
3. 完成修改并在本地运行构建与测试。
4. 将分支推送到自己的 Fork 仓库，向 `dboy1981/OpenBacklot:main` 提交 Pull Request。
5. 首次贡献者的 PR 需要由维护者审核确认后才会触发 GitHub Actions CI。

### 内部开发者（同仓库分支 + PR）

拥有主仓库写权限的内部成员无需 Fork，直接在主仓库按分支协作：

1. 拉取最新的 `origin/main` 并切出独立任务分支（不要直接向 `main` 提交）：
   ```sh
   git fetch origin main
   git checkout -b feat/your-topic origin/main
   ```
2. 完成修改并在本地运行构建与测试。
3. 推送分支到 `origin`，向 `main` 提交 Pull Request。
4. 合入前再次同步最新的 `origin/main` 并解决冲突，等待 CI 通过与同事/维护者审批后合入，合入后删除已合并的远程分支。

## 目录说明

- `apps/service/` 与 `apps/workbench/`：本地服务、MCP 入口与浏览器工作台。
- `packages/project/`：作品文件存储、SQLite 元数据与版本历史。
- `packages/production/`：媒体生成任务状态、回执与模型适配器。
- `packages/media/`：FFmpeg/ffprobe 剪辑渲染、字幕与音视频处理。
- `plugins/cindy/` 与 `plugins/deepseek/`：双端插件入口与打包配置。修改共用逻辑时请编辑源文件，并运行 `npm run build:cindy -- --no-bump` 重新生成 `plugins/cindy/node/openbacklot/`。
- `distribution/`：Cindy 与 DeepSeek 安装包构建及发版脚本。
- `README.md` 与 `README.zh-CN.md`：使用方式或命令有变化时，请同步更新中英文说明。

## 本地构建与测试

OpenBacklot 零第三方 npm 依赖，克隆后无需执行 `npm install`。

### 环境要求

- Node.js 22.13+
- `zip`
- `ffmpeg` 与 `ffprobe`
- Chrome 或 Chromium（部分字幕与渲染测试需要）

### 完整验证

部分测试会直接校验生成的 Cindy 运行文件与双端安装包，请按顺序执行：

```sh
npm run build:cindy -- --no-bump
npm run build:deepseek
npm test -- --test-concurrency=2
```

小范围回归可直接运行单个或多个测试文件：

```sh
node --test test/service.test.js test/host-cli.test.js
```

也可以提前执行 CI 的路径与分发检查：

```sh
python3 .github/scripts/check-distribution.py source
```

## Pull Request 规范

- 按 [PR 模板](.github/PULL_REQUEST_TEMPLATE.md) 如实填写改动原因、验证方式（客户端、系统、执行命令）及跳过的检查项。
- 保持单个 PR 聚焦单一主题；涉及协议、插件清单或作品数据兼容性的改动请补充回归测试。
- **隐私与安全**：
  - 严禁提交凭据、API Key、`.env`、本机绝对路径、私有作品目录（`.openbacklot/`、`.dsh/`）、内部文档（`doc/`、`docs/`）或未经授权的素材文件。
  - 测试必须在临时目录离线运行，不得调用真实付费模型或依赖个人本机环境。
- **审查与 CI**：
  - PR 触发的 CI 仅持有只读权限，并会保留双端试用安装包 7 天供验证。
  - 自动审查工具会提供初审建议，最终批准、合并与发版由人类维护者决定。

## 许可证

向本仓库提交贡献即表示你同意你的代码按项目的 [MIT 许可证](LICENSE) 发布。
