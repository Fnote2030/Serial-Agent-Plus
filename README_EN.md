# Serial Agent Plus

中文版本：[README.md](README.md)

> **Note**: This project, **Serial Agent Plus**, is an unofficial fork of [Rance-OwO/Serial-Agent](https://github.com/Rance-OwO/Serial-Agent) focused on enhanced serial features. All credit for the original project belongs to the upstream authors. This repository keeps the upstream MIT license and original copyright notices, and only differentiates the publishing identifiers.

Serial Agent Plus is an AI-powered embedded serial debugging platform. It chains a VS Code extension, an MCP server, and a skill into one reusable workflow, so reading logs, sending commands, and analysing problems can be shared between you and AI agents.

**Contents**

- [What This Project Does](#what-this-project-does)
- [Requirements](#requirements)
- [Quick Start In Three Steps](#quick-start-in-three-steps)
- [How The Chain Works](#how-the-chain-works)
- [Two Deliverables](#two-deliverables)
- [Why Two Deliverables And One Repo](#why-two-deliverables-and-one-repo)
- [Repository Structure](#repository-structure)
- [Development Commands](#development-commands)
- [FAQ](#faq)

## What This Project Does

**Serial workspace (VS Code extension)**

- Up to 10 independent Serial Monitors, each with its own connection config, log buffer, send history and terminal session
- The sidebar tab and the editor-area panel are two viewports of the same monitor: logs, terminal, send draft, quick commands and `Cycle` state stay in sync
- The log panel is a direct terminal: type commands in the log, paste with `Ctrl+V`, complete with `Tab`, recall with `↑/↓`
- Byte-capped log buffer with per-monitor `Save` export (the file starts with a serial-info header)

**AI integration (MCP + Bridge)**

- The extension embeds a local Bridge that exposes real serial state, log buffers and send abilities as an authenticated HTTP API
- `Serial Agent Plus MCP` wraps those endpoints as MCP tools over stdio, so AI clients can read status, watch RX logs, and send TX commands

**Workflow layer (Skill)**

- The skill teaches an agent to pick the right MCP tools and workflow, and to tell read-only inspection apart from open-loop serial work

The result is one local chain: `AI Agent -> MCP -> Bridge -> extension -> serial device`.

## Requirements

| Item | Requirement | Notes |
| --- | --- | --- |
| VS Code | `>= 1.85.0` | Minimum declared in `engines.vscode` |
| Node.js | `>= 20` (20 / 22 / 24 recommended) | Development and tests only; the MCP runtime needs Node 18+ |
| OS | Windows / macOS / Linux | Friendly COM port names are read through PowerShell on Windows only |

Nothing in the chain requires network access: extension, MCP and Bridge all run locally.

## Quick Start In Three Steps

### Step 1: Install the `Serial Agent Plus` VS Code extension

The extension is the runtime entry point of the whole chain.

| Install method | When to use it |
| --- | --- |
| Search `Serial Agent Plus` in the Marketplace | Most users, least effort |
| Install the `.vsix` from Releases | You need a pinned version, or the Marketplace lags behind |
| Build from source | You are developing or validating this repo |

See the extension docs for the VSIX and build-from-source steps:

- [packages/serialagent-plus/README_EN.md](packages/serialagent-plus/README_EN.md)

> The extension alone is a complete serial workspace; continue with steps 2 and 3 only when you want the AI loop.

### Step 2: Configure the MCP server

**The extension generates the MCP config automatically**: on first activation it writes
the `serialagent-plus` entry into the user-level `mcp.json` (an existing old-shaped entry
is upgraded in place to the form below; afterwards it stays idempotent and never touches
other entries). Handling of a missing entry depends on the VS Code version: older
versions (< 1.148, no managed MCP migration) always write it back; newer versions
(≥ 1.148, where the MCP management can migrate file-based configs into the managed
store) inject **once** — if you later delete the entry manually, or VS Code migrates it,
the extension will not write it back — so no duplicate entries pile up. Usually no
manual step is needed — install the extension, open VS Code, and the AI client
discovers `serialagent-plus` right away.

If manual configuration is required (for example the entry did not appear, the client
does not support the user-level `mcp.json`, or you use another client), **stdio is the
recommended configuration** — it is fully static (no port/token/paths) and survives
Settings Sync across machines without conflicts:

> [!WARNING]
> **Multiple windows**: the stdio entry re-reads the discovery file on every tool call
> and always reaches the Bridge of the **most recently started VS Code window**. With a
> single window this is invisible; with several windows open, chat MCP tools operate on
> the last-started window's monitors — even when you ask from a different window. To
> control a specific window, use the HTTP setup against that window (see
> "Alternative: HTTP" and "Multiple windows" below).

Send this prompt to the AI:

```text
Please configure an MCP server for me. The display name is serialagent-plus, type stdio,
with this exact JSON:
{
  "command": "node",
  "args": [
    "-e",
    "const fs = require('fs');\nconst path = require('path');\nconst home = require('os').homedir();\n// 扩展根候选：稳定版 / Insiders / VSCodium（静态探测，跨设备一致）\nconst roots = ['.vscode', '.vscode-insiders', '.vscode-oss'].map((d) => path.join(home, d, 'extensions'));\nconst re = new RegExp('^fnote2030.serialagent-plus-(\\\\d+)\\\\.(\\\\d+)\\\\.(\\\\d+)$');\nlet candidates = [];\nfor (const extRoot of roots) {\n  let dirs = [];\n  try { dirs = fs.readdirSync(extRoot); } catch (err) {}\n  for (const d of dirs) {\n    const m = re.exec(d);\n    if (m) { candidates.push({ extRoot, dir: d, v: [Number(m[1]), Number(m[2]), Number(m[3])] }); }\n  }\n}\n// 语义化版本数值排序（字典序会把 1.0.10 排在 1.0.9 之前，选错旧版本）\ncandidates.sort((a, b) => {\n  for (let i = 0; i < 3; i++) {\n    const diff = a.v[i] - b.v[i];\n    if (diff) { return diff; }\n  }\n  return 0;\n});\nif (candidates.length === 0) {\n  console.error('[Serial Agent Plus] Extension not found under ' + roots.join(' ; ') + '. Install the extension or open VS Code once.');\n  process.exit(1);\n}\nconst latest = candidates[candidates.length - 1];\ntry {\n  require(path.join(latest.extRoot, latest.dir, 'dist', 'mcp-server.js'));\n} catch (err) {\n  console.error('[Serial Agent Plus] MCP server failed to start: ' + (err && err.message ? err.message : err));\n  process.exit(1);\n}"
  ]
}
```

Notes:

- The MCP service ships inside the extension (`dist/mcp-server.js`); no npm package needed
- This config is **100% static**: no port, no token, no absolute paths. When several
  machines share one account, Settings Sync copies identical values — zero conflicts
- Port and token are read from the local discovery file `~/.serialagent-plus/bridge.json`
  by the stdio process on every call (local Bridge, local token — devices stay isolated).
  When the Bridge is not running the process reports it; opening VS Code restores it

**Alternative: HTTP** (requires a Streamable HTTP client, e.g. VS Code Copilot):

```text
Please configure an MCP server for me. The display name is serialagent-plus and the type is HTTP.
Steps:
1. Read ~/.serialagent-plus/bridge.json (JSON) and take the port and token fields
2. Configure the MCP: url is http://127.0.0.1:<port>/mcp, header Authorization is Bearer <token>
3. If the connection fails, remind me to open VS Code first (the Bridge runs while the extension is active)
```

- The Bridge port and token rotate on every start, so the HTTP config must follow
  (stdio has no such problem — prefer it). Two optional settings can change this:
  `serialagent-plus.bridgeTokenLifetime` = `vscode-session` / `persistent` keeps the
  token stable within the window / across restarts, and `serialagent-plus.bridgePort`
  pins the port (not recommended with multiple VS Code windows — conflicting windows
  fall back to a random port)

**Multiple windows** (when several VS Code windows are open):

- Each window's extension host runs its own Bridge (independent random port/token)
- **The stdio entry always reaches the most recently started Bridge** (the discovery
  file is last-writer-wins). Invisible with one window; with several, chat MCP tools
  operate on the last-started window's monitors
- To control a specific window: use the HTTP setup against that window — copy its
  port and token from that window's `Serial Agent Plus Bridge` output channel
- The monitor list is shared across windows (persisted per profile): additions,
  deletions, and renames from one window sync to the others when they gain focus;
  concurrent edits merge per monitor id, so one window never overwrites another's
  changes wholesale

### Step 3: Feed the skill to your AI

Feed this skill file to the agent:

- [packages/serialagent-plus-skill/SKILL.md](packages/serialagent-plus-skill/SKILL.md)

Recommended approach:

- If your client supports skill installation, install the `serialagent-plus` directory through that mechanism
- Otherwise feed the `SKILL.md` content directly into the model prompt

With all three in place you have a reusable local debugging chain. Many tasks only need open-loop serial interaction.

## How The Chain Works

```text
AI IDE / Agent Client
    -> MCP tools (stdio launcher or /mcp HTTP endpoint — identical tool sets)
    -> Serial Agent Plus VS Code Extension (Bridge and MCP in one process)
    -> Serial Device
```

AI is not just "reading the docs" — it takes part through MCP tools:

- read serial status
- watch RX logs
- read raw received bytes (`read_serial_hex`, independent of the decoded log)
- send TX commands
- draw conclusions from evidence

**Port and token dynamics**: the Bridge port is random on every start (multi-window
safe) and the token rotates too — both are written to `~/.serialagent-plus/bridge.json`.
The stdio launcher re-reads that file on every tool call, so these changes are
transparent to clients; the HTTP configuration must follow the discovery file (or opt
out via settings: `serialagent-plus.bridgeTokenLifetime` = `vscode-session`/`persistent`
keeps the token stable within the window/across restarts, and `serialagent-plus.bridgePort`
pins the port — not recommended with multiple windows).

## Two Deliverables

Two artifacts ship from one source repository with a shared version, **1.1.0**:

| Deliverable | Package / ID | Artifact |
| --- | --- | --- |
| VS Code extension (with the MCP service) | `Fnote2030.serialagent-plus` | `serialagent-plus-<version>.vsix` |
| Skill | `serialagent-plus-skill` (`private` package in this repo) | `SKILL.md` plus prompt assets |

### 1. Serial Agent Plus

The VS Code extension is the primary product. It owns:

- serial UI
- local serial state
- buffered logs
- Bridge server lifecycle
- the MCP service (`/mcp` endpoint, Streamable HTTP)

Source:

- [packages/serialagent-plus](packages/serialagent-plus)

Docs:

- [packages/serialagent-plus/README_EN.md](packages/serialagent-plus/README_EN.md)

### 2. Serial Agent Plus Skill

The skill is the workflow layer. It helps agents decide whether a task is
read-only or open-loop serial work, then
use MCP tools, the extension, and the local Bridge more effectively. It is not
a replacement for the runtime.

Source:

- [packages/serialagent-plus-skill](packages/serialagent-plus-skill)

Docs:

- [packages/serialagent-plus-skill/README_EN.md](packages/serialagent-plus-skill/README_EN.md)

### MCP tool definition source (no longer published separately)

The single source of truth for the MCP tool definitions lives in
[packages/serialagent-plus-mcp](packages/serialagent-plus-mcp); the extension's
`/mcp` endpoint and the legacy stdio entry share it, keeping tool lists and
schemas identical. The npm package `@fnote2030/serialagent-plus-mcp` is frozen
(new tools such as `read_serial_hex` exist only in the extension's `/mcp`), so
use the HTTP configuration above.

## Why Two Deliverables And One Repo

Serial Agent Plus serves three usage modes:

- developers using the serial workspace directly in VS Code
- AI agents calling serial capabilities through MCP
- teams or agents reusing one debugging workflow through the skill

With MCP merged into the extension process, the deliverables converge to the
extension and the skill; it is not split into separate repositories because:

- the MCP tool definitions are strongly coupled with the extension's Bridge
  (they call into the same process)
- the skill is a workflow layer, not an independent runtime
- one repository keeps versions, READMEs and architecture docs in sync

## Repository Structure

```text
packages/
  serialagent-plus/          # VS Code extension (serial UI, Bridge + MCP runtime)
  serialagent-plus-mcp/      # MCP tool definition source (shared by /mcp and legacy stdio)
  serialagent-plus-skill/    # skill workflow and prompt assets
tests/                       # Vitest suites
tsconfig.base.json           # shared TypeScript options
tsconfig.bridge.json         # config for the standalone Bridge test scripts
vitest.config.ts
```

Inside the extension package:

```text
packages/serialagent-plus/
  src/                       # extension host: serial, monitors, Bridge, terminal session
  media/                     # webview assets: main.js / main.css / shared pure modules
  image/README/              # screenshots used by the extension README
  .vscodeignore              # packaging rules (allow-list for native .node binaries)
  pack.js                    # standalone packaging script (avoids npm workspace symlink clashes)
```

## Development Commands

Install dependencies from the repository root:

```bash
npm install
```

Common commands:

| Command | Purpose |
| --- | --- |
| `npm test` | Run the full Vitest suite |
| `npm run test:watch` | Watch mode |
| `npm run build --workspaces` | Build the extension (webpack) and MCP (tsc) |
| `npm --workspace packages/serialagent-plus run build` | Build the extension only |
| `npm --workspace packages/serialagent-plus run pack` | Package a VSIX into `packages/serialagent-plus/` |
| `npm --workspace packages/serialagent-plus-mcp run build` | Build the MCP package only |

Type checking (three independent configs):

```bash
npx tsc -p packages/serialagent-plus/tsconfig.json --noEmit
npx tsc -p packages/serialagent-plus-mcp/tsconfig.json --noEmit
npx tsc -p tsconfig.bridge.json --noEmit
```

Debug the extension locally:

```bash
code --extensionDevelopmentPath=packages/serialagent-plus
```

Or pick `Run Serial Agent Plus Extension` in VS Code's Run and Debug view.

> Tests must stay isolated from a live instance: the Bridge discovery file lives at
> `~/.serialagent-plus/bridge.json`, and the suites use a temp directory so a running
> Bridge is never overwritten.

## FAQ

**Can I use it with just the extension?**

Yes. The extension is a complete serial workspace; MCP and the skill only matter when AI joins.

**Are monitors and serial settings restored after a reload?**

Yes. The monitor list, connection settings (port / baud / frame / flow control) and send history persist per monitor. If a saved port no longer exists, that monitor clears the port and logs a `[WARN]` line (baud and other preferences stay). Auto-connecting on startup is controlled by `serialagent-plus.autoConnectOnStartup`, off by default.

**Why does opening the Bridge in a browser return `AUTH_REQUIRED`?**

The Bridge is a local API behind `Bearer` authentication, not a web page. A browser address bar cannot send the header, so this is expected — use PowerShell, curl, Postman, or an MCP client.

**MCP is configured but tool calls still fail?**

Check in order: is the extension running (the Bridge lives inside it) → does `~/.serialagent-plus/bridge.json` exist → is the monitor connected (monitors start disconnected after a window reload, so `/api/send` returns `SERIAL_NOT_CONNECTED`).

**Can it coexist with upstream `Serial Agent`?**

Yes. Extension ID, command IDs, settings keys (`serialagent-plus.*`) and the discovery path are all distinct from upstream.

**What changes when migrating from upstream?**

Settings keys were renamed and are not auto-migrated, and the Keil build/flash commands plus the `F7` binding were removed.

## About Modifications And Forks

This project is developed end-to-end with AI assistance (a human drives the
requirements and reviews the results) and is maintained primarily for its
author's own workflow; external feature requests and pull requests are not
actively triaged. If you want to change something, feel free to modify the
source directly (fork it or patch it locally) — AI agents work well on this
codebase too. The repository structure and the `npm test` / type-check
commands above should help you verify your changes.

If you publish a derivative, please follow [LICENSE](LICENSE) (MIT), keep the original
copyright notices, and keep the published identifiers distinct from upstream
[Serial-Agent](https://github.com/Rance-OwO/Serial-Agent).

## License

See [LICENSE](LICENSE).
