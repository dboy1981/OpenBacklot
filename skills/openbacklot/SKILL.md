---
name: openbacklot
description: Install, connect, verify, or troubleshoot OpenBacklot (OB) local MCP server in AI coding agents such as Claude Code, Codex, Cursor, OpenCode, OpenClaw, Hermes, and Antigravity. Use when the user asks to install or set up OpenBacklot, connect an agent to OpenBacklot, fix OpenBacklot connection or media tools, or start a film/video editing project when OpenBacklot MCP tools are not yet connected.
license: MIT
compatibility: Requires Node.js 22.13+ (with built-in node:sqlite) and Git. Optional FFmpeg and ffprobe are required for video rendering and local editing.
---

# OpenBacklot Agent Setup & Entry Skill

OpenBacklot is a local workspace and stdio MCP server for scripting, storyboarding, footage management, and video editing.

This skill only handles **installation, MCP connection, environment checks, updates, and first-step handoff**. Once the `openbacklot` MCP server is connected, follow the live tool schemas, receipts, and checklists returned by the MCP tools directly—do not invent or override production rules.

## Step 1: Check whether OpenBacklot MCP is already connected

Inspect the tools available in your current session. Separate offline checks from downloads. Keep connection credentials outside the project.

- **If `openbacklot` MCP tools are already available** (such as `manage_project`, `get_plan`, `save_content`, or `prepare_generation`) and the user is not asking to reinstall, reconnect, inspect tools, or revoke access:
  - Skip installation completely and start working with the MCP tools.
  - To resume an existing project, call `manage_project(action="list")` and `get_plan(projectId=..., resume=true)`.
  - To start a new film or standalone edit, call `manage_project(action="create", ...)`.
- **If `openbacklot` MCP tools are missing**, or the user explicitly asks to install, connect, update, diagnose, or disconnect OpenBacklot, continue below.

## Step 2: Check runtime prerequisites

Run a single shell check for Node.js (`>= 22.13.0`), built-in `node:sqlite`, and Git:

```sh
node -v && node --no-warnings -e "import('node:sqlite').then(() => console.log('node:sqlite ok'))" && git --version
```

- If `node` is missing, older than `22.13.0`, or `node:sqlite` fails, stop and ask the user to install or switch to Node.js 22.13+ (for example via `nvm`, `fnm`, Homebrew, or nodejs.org), then re-run setup. Do not overwrite system Node installations without explicit consent.
- If `git` is missing and no local OpenBacklot checkout exists, ask the user to install Git or download the source archive from `https://github.com/dboy1981/OpenBacklot`.

## Step 3: Locate or install OpenBacklot in a permanent folder

OpenBacklot has **zero npm runtime dependencies**—no `npm install` is needed. However, the MCP configuration stores the absolute path to `bin/openbacklot.js`, so the source folder **must be kept in a permanent location** (never `/tmp` or a throwaway directory).

1. Check if an OpenBacklot checkout already exists:
   - First check the current workspace: `./bin/openbacklot.js` and `./package.json` with `"name": "openbacklot"`.
   - Next check the default permanent install directory:
     - macOS / Linux: `~/.local/share/openbacklot`
     - Windows: `%LOCALAPPDATA%\openbacklot`
   - Keep the source checkout separate from `~/.openbacklot` (workspace config & host credentials) and `~/OpenBacklot` (default user film projects folder).
2. If no local checkout exists, tell the user the target path and clone the repository:

```sh
git clone --depth 1 https://github.com/dboy1981/OpenBacklot.git ~/.local/share/openbacklot
```

Use a user-specified directory if they ask for a custom location.

## Step 4: Connect the current agent via `host setup`

Identify the user's current agent platform (ask if uncertain):

| Agent client | Platform argument | Default MCP config path |
| --- | --- | --- |
| Claude Code | `claude-code` | `~/.claude.json` |
| Codex | `codex` | `~/.codex/config.toml` |
| Cursor | `cursor` | `~/.cursor/mcp.json` |
| OpenCode | `opencode` | `~/.config/opencode/opencode.json` |
| OpenClaw | `openclaw` | `~/.openclaw/mcp.json` |
| Hermes | `hermes` | `~/.hermes/mcp.json` |
| Antigravity | `antigravity` | `~/.gemini/antigravity/mcp_config.json` |
| Other stdio MCP client | *(use `host add`)* | Manual registration |

### For supported platforms

1. Always preview the config change first (no files written, no token issued):

```sh
node <install-dir>/bin/openbacklot.js host setup <platform> --dry-run
```

2. Show the user which config file will be updated (existing entries are preserved and backed up to `<config>.bak`).
3. If the user has already asked you to install/connect OpenBacklot in this turn—or once they confirm—apply the setup:

```sh
node <install-dir>/bin/openbacklot.js host setup <platform>
```

4. If `host setup` reports that `<platform>` already has an active credential:
   - Run `node <install-dir>/bin/openbacklot.js host doctor` first to see whether the client config is already registered.
   - Only pass `--rotate` after telling the user it will revoke the old token and rewrite the client config:

```sh
node <install-dir>/bin/openbacklot.js host setup <platform> --rotate
```

### For other stdio MCP clients

Run:

```sh
node <install-dir>/bin/openbacklot.js host add <client-name>
```

The credential is printed once. Help the user place the command, args, and `OPENBACKLOT_TOKEN` into their client's local MCP config. **Never commit, log, or echo `OPENBACKLOT_TOKEN` into shared files or public text.**

## Step 5: Verify and activate

Run the built-in environment doctor:

```sh
node <install-dir>/bin/openbacklot.js host doctor
```

Report the check results concisely:

1. **Restart required**: Tell the user to **restart or open a new session** in their agent client so the newly registered `openbacklot` stdio MCP server loads.
2. **Media tools**: If `ffmpeg` or `ffprobe` is missing, explain that scriptwriting and storyboarding work immediately, while video rendering and editing need FFmpeg and ffprobe (for example `brew install ffmpeg` on macOS, or via `manage_project(action="repair_tools")` once connected).
3. **Browser workbench**: Mention that they can also open the local workbench immediately at any time with:

```sh
node <install-dir>/bin/openbacklot.js web
```

## Maintenance: update or disconnect

- **Update OpenBacklot** (keeps existing host credentials and projects):

```sh
git -C <install-dir> pull --ff-only
```

Then restart the agent session.

- **Revoke an agent's credential**:

```sh
node <install-dir>/bin/openbacklot.js host revoke <platform-or-client-name>
```

Optionally remove the `openbacklot` entry from the client's MCP config file afterward.

- **Local workbench / safety boundaries**:
  - Do not copy, print, or expose `OPENBACKLOT_TOKEN` or `~/.openbacklot/` credentials.
  - Do not enable paid cloud image/video/voice providers or external material uploads without explicit user confirmation.
