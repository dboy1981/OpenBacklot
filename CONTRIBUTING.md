# Contributing to OpenBacklot

[简体中文](CONTRIBUTING.zh-CN.md)

Thank you for your interest in contributing to OpenBacklot. This guide covers both external and internal collaboration workflows, local verification, and pull request standards.

## Collaboration workflow

`main` is protected by a repository Ruleset: pull requests must pass the `Test and package` CI check and receive at least one approving review before merging. Repository maintainers handle version bumps and `vX.Y.Z` release tags.

### External contributors (Fork + PR)

1. Fork `dboy1981/OpenBacklot` to your own GitHub account and clone your fork.
2. Add the upstream repository and branch off the latest `main`:
   ```sh
   git remote add upstream https://github.com/dboy1981/OpenBacklot.git
   git fetch upstream main
   git checkout -b feat/your-topic upstream/main
   ```
3. Make your changes and run the local checks below.
4. Push the branch to your fork and open a Pull Request against `dboy1981/OpenBacklot:main`.
5. For first-time contributors, a maintainer will review and approve the CI run before GitHub Actions executes.

### Internal collaborators (Branch + PR)

Members with write access to `dboy1981/OpenBacklot` do not need to fork:

1. Sync with the latest `origin/main` and create a task branch:
   ```sh
   git fetch origin main
   git checkout -b feat/your-topic origin/main
   ```
2. Develop and run the local checks below.
3. Push your branch to `origin` and open a Pull Request against `main`.
4. Before merging, sync your branch with the latest `origin/main`, resolve any conflicts, and ensure CI and review checks pass. Delete the feature branch after merging.

## Repository layout

- `apps/service/` and `apps/workbench/`: local HTTP/MCP service and browser studio.
- `packages/project/`: project files, SQLite metadata, and version history.
- `packages/production/`: generation job lifecycle, receipts, and provider adapters.
- `packages/media/`: FFmpeg/ffprobe rendering, subtitles, and audio/video tools.
- `plugins/cindy/` and `plugins/deepseek/`: platform plugins and packaging entry points. When editing shared code, modify the source files and rebuild `plugins/cindy/node/openbacklot/` with `npm run build:cindy -- --no-bump`.
- `distribution/`: build and release scripts for both plugin archives.
- `README.md` and `README.zh-CN.md`: keep both updated when user-facing behavior or setup commands change.

## Local setup, build, and test

OpenBacklot has zero third-party npm dependencies—no `npm install` is required.

### Prerequisites

- Node.js 22.13+
- `zip`
- `ffmpeg` and `ffprobe`
- Chrome or Chromium (used by some subtitle/render tests)

### Full verification

Build both plugin archives before running the full test suite, because some tests inspect the generated Cindy runtime and release packages:

```sh
npm run build:cindy -- --no-bump
npm run build:deepseek
npm test -- --test-concurrency=2
```

For quick iteration on a specific area, run targeted test files:

```sh
node --test test/service.test.js test/host-cli.test.js
```

You can also run the tracked-path check that CI uses:

```sh
python3 .github/scripts/check-distribution.py source
```

## Pull request guidelines

- Fill out the [Pull Request template](.github/PULL_REQUEST_TEMPLATE.md), including what changed, how you verified it (client, OS, commands), and any skipped checks.
- Keep pull requests focused. If a change affects MCP tools, plugin manifests, or project storage compatibility, include regression tests.
- **Privacy and safety**:
  - Never commit credentials, API keys, `.env` files, personal paths, private project directories (`.openbacklot/`, `.dsh/`), internal docs (`doc/`, `docs/`), or unapproved media.
  - Tests must run offline in temporary directories without calling paid models or depending on your personal machine state.
- **Review and CI**:
  - CI runs with read-only repository permissions and uploads trial packages retained for 7 days.
  - Automated review comments may highlight potential bugs; human maintainers make final approval, merge, and release decisions.

## License

By contributing to OpenBacklot, you agree that your contributions will be licensed under the [MIT License](LICENSE).
