<p align="center">
  <img src="./media/SerialAgentPlus.png" alt="Serial Agent Plus logo" width="96" />
</p>

# Serial Agent Plus VS Code Extension

Chinese version: [README.md](README.md)

> **Note**: This extension is the VS Code extension of **Serial Agent Plus**. Serial Agent Plus is an unofficial fork of [Rance-OwO/Serial-Agent](https://github.com/Rance-OwO/Serial-Agent) focused on enhanced serial features. All credit for the original project belongs to the upstream authors; this repository keeps the original copyright notices.

`Serial Agent Plus` is a VS Code extension for embedded debugging. It brings a serial workspace and a local Bridge runtime into the same workspace, so you can either debug devices manually or expose the exact same real runtime to AI clients.

Upstream project:

- <https://github.com/Rance-OwO/Serial-Agent>

> [!IMPORTANT]
> The extension can already be used on its own as a local serial workspace.
> If you want the AI closed loop, you still need to configure both `Serial Agent Plus MCP` and `Serial Agent Plus Skill`.
> The extension owns the local runtime, the MCP package exposes capabilities to AI clients, and the skill gives the AI workflow rules and usage guidance.

## What This Extension Is

Many serial tools only solve two things: watch logs and send commands. `Serial Agent Plus` goes further by bringing several common parts of an embedded debugging loop into VS Code:

- serial connect, disconnect, log observation, and command sending
- a local Bridge server for `Serial Agent Plus MCP`

If you only want to use VS Code as a serial workspace, the extension already works on its own.  
If you want AI to access the same real serial state and log buffer, continue by wiring in the `MCP` and the `Skill`.

## What Scenarios It Fits

- You want to finish serial connection, log observation, and command sending inside VS Code
- You want AI to call the real local serial state and log buffer through MCP instead of only reading docs
- You want to turn "observe logs -> send commands -> analyze -> verify again" into a reusable workflow

## How It Relates To MCP / Skill

These three parts have different responsibilities:

- Extension: the local runtime. It owns serial state, logs, and Bridge lifecycle
- MCP: the tool exposure layer. It provides the extension capabilities to AI clients through stdio MCP tools
- Skill: the workflow layer. It helps the AI choose the right tools, understand task mode, and report with evidence

Their typical chain looks like this:

```text
AI IDE / Agent Client
    -> Serial Agent Plus MCP
    -> Local Bridge
    -> Serial Agent Plus VS Code Extension
    -> Serial Device
```

If your goal is only "a local serial tool", you can stop at the extension layer.  
If your goal is "AI participates in the real debugging loop", you need the next two layers as well.

## What You Can Do Directly In The Extension

### Multiple Serial Monitors (up to 10)

- Tab bar manages monitors: `+` on the Serial Monitor header row to add (disabled at 10), per-tab `×` to delete (silently disconnects; hidden when only one remains), double-click a tab to rename (uniqueness enforced); the header row shows `index=name` like the tabs (the index is fixed) and double-clicking it renames too — the new name syncs to tabs, header rows and editor panel titles
- Index and default title are both smallest-free allocated (shown as `1=Serial Monitor1`); renaming keeps the index prefix and the index never changes
- Each monitor owns its serial config, log buffer, send history, terminal session, trigger rules, and sequence rows, plus per-monitor panel open states (config drawer / advanced panel / history dropdown); legacy global quick commands migrate into the first monitor automatically. Quick commands are **shared** across all monitors by default (the `serialagent-plus.quickCommandsScope` setting switches to per-monitor maintenance; existing commands are carried over on switch). A port already opened by another monitor is rejected with the owner named. Monitor definitions are shared across windows: additions/deletions/renames sync to other windows on focus, and concurrent edits merge per monitor (deletions propagate via tombstones) instead of overwriting each other wholesale
- Connection settings (port / baud rate / frame / flow control) persist per monitor: after a reload the port dropdown still points at the device used last time; if that device is gone the port is cleared with a `[WARN]` log line (baud and other preferences stay, so you only pick the new device). Auto-connecting on startup is controlled by `serialagent-plus.autoConnectOnStartup` (off by default)
- The sidebar tabs and editor-area panels are two viewports of the same monitors: log/terminal snapshots, send draft/history, display/send/view options, serial config form, quick commands and `Cycle` state all sync in real time; the periodic timer runs once in the extension host, so two open viewports still send only once per tick
- The circuit-board icon on the editor tab bar (labelled `Serial Monitor` in English and `串口监视器` in Chinese, following `serialagent-plus.language` / the VS Code display language) opens a dropdown right below the button listing every monitor by index (`Monitor 1`…); picking one opens it in the editor area. The trailing `Select Serial Monitor...` entry lists monitors with their names and connection state (contributed menu labels are static in VS Code, so they cannot follow renames or connection changes — the detailed view lives there). Inside the sidebar the monitor title-row button opens the current monitor directly (hidden inside editor-area panels); placement follows `serialagent-plus.monitorOpenTarget` (`active` current group / `beside` new group to the right); monitor tabs can be dragged or moved to other editor groups like regular editors (each monitor has a single panel in the editor area: dragging moves it rather than creating a copy; when a native Split Right / Left / Up / Down is used on a monitor tab, no second view is created either — instead the monitor tab that was active before the split is moved into the newly created group, effectively a move right / left / up / down. The built-in VS Code menu labels are fixed by VS Code and cannot be renamed by extensions)

### Serial workspace

- Connect to and disconnect from serial devices directly inside VS Code: the monitor status bar's `Open` / `Close` button toggles the connection, and the `Config` drawer holds port, baud rate, parity, data bits, stop bits and flow control (collapsed by default; the baud field offers presets such as 4800 / 9600 / 256000 / 921600)
- Inspect RX logs and send TX commands in the same view; the log toolbar provides search filtering, `Freeze`, `Copy`, `Save` and one-click clear, while the monitor status bar shows live RX/TX byte counters
- `Copy` / `Save` are split buttons: the main button acts on all log data; the `▾` side opens a list offering all log data, the log area (only the rows currently rendered there — the latest `serialagent-plus.logRenderLines` lines after search filtering, 1000 by default; `0` means the whole log buffer) or the raw RX bytes (hex blocks aggregated into 256-byte chunks, copied/saved on the extension host). The dropdown uses fixed positioning, prefers opening down-right, and flips or clamps to stay fully visible inside the viewport
- Display options: `Time` per-line timestamps (on by default for new monitors), `HEX Recv` hex receive view, `Echo` echo of sent data, `Auto Scroll` follow the newest line, `Wrap` hex idle-gap threshold, and `Encoding` switching (`UTF-8` / `GBK`, handy for firmware printing Chinese)
- The send area supports `Hex` sending, an `End` line ending (None/LF/CRLF/CR), a send-history dropdown (pick to reuse, delete a single entry) and `Cycle` periodic sending (configurable ms interval, off by default; the timer runs once in the extension host and is shared by all viewports)
- Echo lines are `[time] TX>> data` (timestamp first, identical for manual send, quick commands and `Cycle`); HEX sends are labelled `[time] TX HEX>> 11 22 33` (bytes normalised to uppercase two-character groups) and are hidden when `Echo` is off. MCP sends echo as `MCP TX>> …` / `MCP TX HEX>> …`
- HEX display idle-gap wrap: a hex line is committed once the inter-byte gap exceeds the `Wrap` option (default 20ms, minimum 1ms) instead of breaking per serial chunk; text display still wraps on CR/LF only — data without CR/LF (prompt/echo) stays on the live line
- `Ctrl+C`: copies selected log text when there is a selection, and only sends ETX to the device when nothing is selected; releasing a selection never jumps the view back to the last line (AutoScroll only follows new data)
- `Clear` resets committed lines, RX/TX counters and the terminal live line, so un-terminated RX (hex bytes received in text mode) does not stay on screen
- Configurable log buffer cap via the VS Code setting `serialagent-plus.logBufferKB` (KB, default 1024=1MB, max 10240=10MB): limits total UTF-8 bytes, dropping the oldest lines first; the log view and the extension log buffer (Save/MCP readback) share this one setting. Unterminated lines are additionally guarded by a 1MB RX byte buffer
- `Save` exports the active monitor log: the default file name is `serial-agent-plus-<monitor>-<YYYYMMDDHHmmss>.log` (spaces and illegal characters become `-`, default directory is the workspace root) and the file starts with a serial-info header (monitor, connection state, port, baud rate, frame, flow control, encoding, RX/TX byte counts, export time, line count) followed by `# ===== log data =====` and the log body; the save dialog button and file-type names follow `serialagent-plus.language` (e.g. `Save Serial Log` / `Log Files` in English, `保存串口日志` / `日志文件` in Chinese)
- `Freeze` stops the log view entirely: data keeps accumulating in the background while the view stays frozen (handy for reading/copying a fixed snapshot — a text selection is never wiped by incoming logs); `Resume` refreshes it once. While text is selected the view also pauses rebuilding so `Ctrl+C` can copy
- The log panel is a direct terminal: click it and printable keys go into a local input line rendered inline with the live device prompt (e.g. `msh > ls▌`; falls back to a `>` prefix when there is no live line — no separate input row); `Enter` sends the whole line plus CR to the device, while `Tab`/`↑`/`↓`/arrow/Home/End/Del keys **pass through immediately** as byte sequences (ESC[A/B etc.); paste via `Ctrl+V` / the context menu works in this input line (the extension reads the clipboard; tabs become spaces, control characters are dropped, 4096 chars per paste; single-line pastes only fill the line, multi-line pastes submit line by line like typing + Enter); `Ctrl+C` copies the selected log text when there is a selection, and only clears the line and sends ETX when nothing is selected; sending while disconnected connects with the current config first. `↑/↓` history recall and `Tab` completion sync the device redraw back into the local input line — at that point the device edit buffer already holds the line, so Enter only sends CR (if you edited the line locally, it first backspace-clears the device line and resends), preventing the device from appending the command into `lsls`
- The send box character mode supports embedded escape sequences: `\r` `\n` `\t` `\x41` `\\` are converted to the corresponding bytes
- Use it in the sidebar, or open it in a dedicated tab from the `Serial Monitor` dropdown on the editor tab bar (both viewports share the same monitor state)

The image below is the serial panel itself. It can be used as a daily serial tool, and it is also the local runtime entrypoint for the full AI debugging chain.

<p align="left">
  <img src="./image/README/serial-monitor-panel.png" alt="Serial panel screenshot" width="420" />
</p>

### Local Bridge runtime

- The extension starts a local Bridge server for `Serial Agent Plus MCP`
- Bridge discovery data is written to:

```text
~/.serialagent-plus/bridge.json
```

- The extension is the real runtime that owns serial state and log buffers
- If the extension is not running, MCP may start successfully but tool calls will still fail

> [!WARNING]
> **Multiple-window behavior**: every VS Code window's extension host starts its own
> Bridge (independent random port/token), and the discovery file `bridge.json` follows
> last-writer-wins — the stdio MCP re-reads it on every tool call, so it **always routes
> to the most recently started window's Bridge**. This is invisible with a single window;
> with several windows open, AI tool calls operate on the last-started window's monitors,
> regardless of the window you ask from (connection state, logs, and counters are that
> window's live data). To control a specific window: copy its port and token from that
> window's `Serial Agent Plus Bridge` output channel and connect over HTTP to its `/mcp`
> endpoint (see "Multiple windows" in the root README).

If you want the AI closed loop later, this Bridge is the key middle layer.  
It is not a normal webpage for direct browser use. It is a local API runtime with authentication.

The status bar also has two permanent entries: `$(plug) Serial <connected>/<total>` (click to focus the panel) and `$(broadcast) SA Bridge Ready` / `$(circle-slash) SA Bridge Off` (click to start or stop the Bridge).

## Install

### Option 1: Install from Marketplace

If you install the extension from Visual Studio Marketplace, just search for `Serial Agent Plus`.

This path is the easiest option for regular users.

### Option 2: Install a VSIX

If you have a `.vsix` file from the Release page, you can install it directly in VS Code.

Common UI steps:

1. Open `Extensions` in VS Code
2. Click the `...` menu in the top-right corner
3. Choose `Install from VSIX...`
4. Select the downloaded `.vsix` file

Or use the command line:

```bash
code --install-extension serialagent-plus-<version>.vsix
```

This path fits when:

- you are using a GitHub Release artifact
- you want to install a specific fixed version
- Marketplace has not yet updated to the version you want

### Option 3: Build from source

Run the following from the repository root:

```bash
npm install
npm --workspace packages/serialagent-plus run build
npm --workspace packages/serialagent-plus run pack
```

The packaged VSIX will be written to `packages/serialagent-plus/`.

This path fits when:

- you are developing or validating the extension
- you want to install the latest local build from source

## Quick Start

### Path 1: Use it as a local serial workspace

This is the shortest path. You do not need MCP first, and you do not need the Skill first.

1. Click the `Serial Agent Plus` icon in the VS Code activity bar to open the `Serial Monitor` view
2. Expand the `Config` drawer and pick the port and baud rate (parity, data bits, stop bits and flow control are optional)
3. Click `Open` on the right side of the monitor status bar to establish the serial connection
4. Observe RX output in the log area (search filtering, `Freeze`, `Copy` / `Save` are available)
5. Type into the send area and click `Send`, or click the log area to use the built-in terminal
6. When you want a separate window, click the `Serial Monitor` icon on the editor tab bar and pick a monitor from the dropdown

Common commands (Command Palette, `Ctrl+Shift+P`):

- `Select Serial Monitor...`: pick a monitor (name and connection state shown) and open it in the editor area
- `Refresh Serial Ports`
- `Disconnect Serial Port`
- `Clear Serial Log`
- `Toggle Serial Connection`
- `Toggle MCP Bridge Server`

If your goal is only serial connection, log observation, and command sending, you can already start here.

### Path 2: Add the AI closed loop

If you want AI to actually call local serial state and log buffers instead of only reading the README or guessing from logs, continue with the `Bridge -> MCP -> Skill` chain.

#### Step 1: Make sure the extension is already running

This is the prerequisite for the entire loop.  
The extension must start first, because the Bridge, local serial state, and log buffers are all owned by the extension runtime.

You can do either of the following first:

- click the `Serial Agent Plus` icon in the activity bar to open the `Serial Monitor` view
- run `Select Serial Monitor...` from the command palette to open any monitor in the editor area

#### Step 2: Confirm that the local Bridge has started

After the extension starts the local Bridge, it writes the discovery file:

```text
~/.serialagent-plus/bridge.json
```

On Windows this usually maps to:

```text
C:\Users\<your-user-name>\.serialagent-plus\bridge.json
```

This file will contain the current Bridge:

- `port`
- `token`
- `pid`
- `startedAt`

Its purpose is not manual editing. Its purpose is to let `Serial Agent Plus MCP` know which local Bridge instance to connect to.

#### Step 3: Understand why opening the Bridge in a browser returns `AUTH_REQUIRED`

Many people first try to open:

```text
http://127.0.0.1:<port>/api/status
```

Then they see something like:

```json
{"success":false,"error":{"code":"AUTH_REQUIRED","message":"Missing Authorization header"}}
```

This is not a failure. It actually proves that the Bridge is already running.  
The reason is that the Bridge is not a normal webpage. It is a local API that requires a `Bearer Token`.

That means:

- opening it directly in the browser address bar is usually not the right path
- PowerShell, curl, Postman, or Apifox can be used for token-based API debugging
- MCP clients also work by reading `bridge.json` first and then calling the Bridge with the token

#### Step 4: Configure `Serial Agent Plus MCP`

Recommended next reading:

- [../serialagent-plus-mcp/README_EN.md](../serialagent-plus-mcp/README_EN.md)
- [../../README_EN.md](../../README_EN.md)

The most common MCP configuration looks like this:

```json
{
  "type": "stdio",
  "command": "npx",
  "args": ["-y", "@fnote2030/serialagent-plus-mcp"]
}
```

This configuration means:

- the MCP process communicates with the AI client over stdio
- after startup, the MCP process reads `~/.serialagent-plus/bridge.json`
- it forwards tool calls to the local Bridge started by the extension

If the extension is not running, you may see a situation that looks like "MCP is configured, but tool calls still fail".  
That usually does not mean MCP logic is broken. It usually means the extension-side local runtime is not ready yet.

#### Step 5: Feed the `Serial Agent Plus Skill` to the AI

Recommended next reading:

- [../serialagent-plus-skill/README_EN.md](../serialagent-plus-skill/README_EN.md)
- [../serialagent-plus-skill/SKILL.md](../serialagent-plus-skill/SKILL.md)

The `Skill` does not provide runtime capabilities. It helps the AI use this MCP toolset more consistently.  
For example, it helps the AI decide whether the current task is:

- read-only inspection
- open-loop serial interaction

If your AI client supports skill installation, prefer the client's native installation flow.  
If the client does not support skills, you can still feed the contents of `SKILL.md` directly into the model prompt.

#### Step 6: Run one minimal closed-loop verification

Once the extension, MCP, and Skill are all in place, do one minimal verification instead of jumping directly into a complex task.

A typical minimal goal is:

1. confirm that the extension is open
2. confirm that the Bridge discovery file exists
3. let the AI check current serial status through MCP
4. let the AI list serial ports
5. connect to a serial port if needed
6. send one simple command and wait for the response

The point of this step is to verify that the AI is seeing the same real runtime you are using in VS Code, not a simulated environment.

## Common Questions

### 1. Why does opening the Bridge in a browser return `AUTH_REQUIRED`

Because the Bridge is a local API with authentication, not a public webpage.  
If you access it directly without `Authorization: Bearer <token>`, it returns an auth error. This usually means the service is alive, not broken.

### 2. Why do tool calls still fail even though MCP is configured

The common reason is that the extension is not running, or it is running but the Bridge is not ready yet.  
MCP is only the tool exposure layer. The real serial state and log buffer live in the extension-side local runtime.

### 3. With several VS Code windows open, why does the AI see state from a different window than mine

The stdio MCP re-reads `bridge.json` on every tool call, and that file follows
last-writer-wins — so it **always routes to the most recently started window's Bridge**.
The AI reads that window's live state, regardless of the window you ask from. This is
not stale or cached data: connection state, logs, and counters are the target window's
live data; the monitor list itself is shared across windows (synced on focus).

To control a specific window: copy its port and token from that window's
`Serial Agent Plus Bridge` output channel and have the AI connect over HTTP to that
window's `http://127.0.0.1:<port>/mcp`.

### 4. What if `bridge.json` does not exist

First confirm:

- VS Code is open
- the extension is installed and activated
- you have opened the `Serial Agent Plus` panel or otherwise allowed the extension to start normally

If the discovery file is missing, it usually means the Bridge has not started yet, not that the MCP docs are wrong.

### 5. I only want to use it as a serial tool. Do I still need MCP and Skill

No.  
If you only do local serial connection, log observation, and command sending, the extension itself is enough.

### 6. What is the difference between the sidebar panel and the editor-area panel

They are simply two viewports of the same monitor: log and terminal state, send draft and history, all options, the serial config form, quick commands and `Cycle` state sync in real time, and the periodic timer runs once in the extension host so two open viewports still send only once per tick. The editor-area panel hides the tab strip and the "open in editor area" button, while the sidebar keeps multi-monitor tab management.

## Settings

| Setting | Default | Description |
| --- | --- | --- |
| `serialagent-plus.portAutoRefresh` | `true` | Refresh the port list automatically while the panel is visible |
| `serialagent-plus.portRefreshIntervalMs` | `3000` | Polling interval for auto refresh (1000–30000 ms) |
| `serialagent-plus.portRefreshMetadataIntervalMs` | `30000` | How often friendly port names refresh on Windows (≥5000 ms) |
| `serialagent-plus.logBufferKB` | `1024` | Log buffer cap in KB (max 10240), shared by the log view and Save/MCP readback. Global setting: passing `logBufferKB` to the MCP `update_monitor_config` tool changes this global value (applies to all monitors), it is not persisted per monitor |
| `serialagent-plus.quickCommandsScope` | `shared` | Quick-command maintenance mode: `shared` keeps one list for all monitors (edits anywhere apply everywhere); `per-monitor` keeps a list per monitor. Existing commands are carried over when you switch |
| `serialagent-plus.monitorOpenTarget` | `active` | Where a monitor opens in the editor area: `active` current group / `beside` new group to the right |
| `serialagent-plus.collapseConfigOnConnect` | `false` | Collapse the Config drawer automatically when a monitor goes from disconnected to connected; off by default so opening a port never changes your layout |
| `serialagent-plus.autoConnectOnStartup` | `false` | On startup, reconnect every monitor to the port it used last time; monitors whose device is gone stay disconnected and their port is cleared. Off by default |

## More Documentation

If you need more than the extension itself and want the full local AI debugging chain, continue with:

- Product overview: [../../README_EN.md](../../README_EN.md)
- MCP docs: [../serialagent-plus-mcp/README_EN.md](../serialagent-plus-mcp/README_EN.md)
- Skill docs: [../serialagent-plus-skill/README_EN.md](../serialagent-plus-skill/README_EN.md)

## Development Notes

- Main entrypoint: `src/extension.ts` (commands, status bar, state aggregation)
- Monitor host: `src/monitor-host.ts` (per-monitor runtime, periodic sending, event fan-out)
- Monitor registry: `src/monitor-registry.ts` (index/name allocation, config and send-history persistence)
- Serial runtime: `src/serial-manager.ts` (connection, log buffer, HEX/text decoding)
- Terminal session: `src/terminal-session.ts` (local line editing, paste, device-line reconciliation)
- Webview coordinator: `src/serial-panel-provider.ts` (view init, cross-viewport sync, log export)
- Port auto refresh: `src/port-auto-refresh.ts`
- Bridge server: `src/bridge-server.ts`
- Codec: `src/text-codec.ts` (UTF-8 / GBK)
- Frontend assets: `media/main.js`, `media/main.css`, `media/terminal-device-line.js` (terminal line simulation shared with the extension side)
- Icons: `media/SerialAgentPlus.png` (extension icon), `media/SerialAgentPlus_icon.svg` (activity bar icon), `media/SerialAgentPlus_logo.svg` (design source, not packaged)

Build and package the extension from the repository root:

```bash
npm test
npm --workspace packages/serialagent-plus run build
npm --workspace packages/serialagent-plus run pack
```

`run pack` writes `serialagent-plus-<version>.vsix` into `packages/serialagent-plus/`.
