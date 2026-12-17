# Serial Agent Plus

English version: [README_EN.md](README_EN.md)

> **声明**：本项目 **Serial Agent Plus** 是 [Rance-OwO/Serial-Agent](https://github.com/Rance-OwO/Serial-Agent) 的非官方衍生版（fork），主要增强串口功能。原始项目版权归原作者所有；本仓库保留上游 MIT 许可证与原始版权声明，仅对发布标识做了区分。

`Serial Agent Plus` 是一个面向嵌入式串口调试场景的 AI 平台。它把 VS Code 插件、MCP 和 Skill 串成一条可复用的工作流，让你能把“看日志、发命令、分析问题”交给 AI 和开发者协同完成。

**目录**

- [这个项目能做到什么](#这个项目能做到什么)
- [环境要求](#环境要求)
- [三步快速上手](#三步快速上手)
- [这条链路是怎么工作的](#这条链路是怎么工作的)
- [三个交付物](#三个交付物)
- [为什么是 3 个交付物，但仍然保留 1 个源码仓](#为什么是-3-个交付物但仍然保留-1-个源码仓)
- [仓库结构](#仓库结构)
- [开发命令](#开发命令)
- [常见问题](#常见问题)

## 这个项目能做到什么

**串口工作台（VS Code 插件）**

- 最多 10 个独立 Serial Monitor：每个监视器拥有自己的连接配置、日志缓冲、发送历史与终端会话
- 侧边栏标签页与编辑器区面板是同一监视器的两个视口，日志、终端、发送草稿、快捷指令、`Cycle` 状态实时同步
- 日志区内置终端：可直接在日志里键入命令、`Ctrl+V` 粘贴、`Tab` 补全与 `↑/↓` 历史召回
- 日志缓冲按字节上限配置，支持按监视器 `Save` 导出（文件头附带串口信息）

**AI 集成（MCP + Bridge）**

- 插件内嵌本地 Bridge，把真实串口状态、日志缓冲和收发能力暴露为带认证的 HTTP API
- MCP 服务已并入 Bridge 进程（`/mcp` 端点，Streamable HTTP）：AI 客户端直连插件即可，
  无需安装独立 npm 包、不存在独立 MCP 进程；工具定义源码保留在仓库内供两个入口共用

**工作流增强（Skill）**

- 通过 Skill 教 AI 正确选择 MCP 工具与工作流，区分只读检查与开环串口操作

最终形成 `AI Agent -> MCP -> Bridge -> 插件 -> 串口设备` 的本地调试链路。

## 环境要求

| 项 | 要求 | 说明 |
| --- | --- | --- |
| VS Code | `>= 1.85.0` | 插件 `engines.vscode` 声明的最小版本 |
| Node.js | `>= 20`（推荐 20 / 22 / 24） | 仅开发与测试需要；MCP 运行时最低 Node 18 |
| 操作系统 | Windows / macOS / Linux | 友好端口名（COM 描述）仅 Windows 通过 PowerShell 读取 |

链路上没有必须联网的环节：插件、MCP、Bridge 全部在本机运行。

## 三步快速上手

### 第一步：安装 VS Code 插件 `Serial Agent Plus`

先安装 VS Code 插件 `Serial Agent Plus`。这是整条本地调试链路的运行时入口。

| 安装方式 | 适用场景 |
| --- | --- |
| Marketplace 搜索 `Serial Agent Plus` | 普通使用者，最省事 |
| 安装 Release 里的 `.vsix` | 需要固定版本或 Marketplace 尚未更新 |
| 从源码构建 | 开发或验证本仓库最新代码 |

VSIX 与源码构建的具体步骤见插件文档：

- [packages/serialagent-plus/README.md](packages/serialagent-plus/README.md)

> 只装插件也能把它当本地串口工作台用；想接上 AI 闭环再继续第二、三步。

### 第二步：给 AI Agent 配置 MCP

**插件激活时会自动生成 MCP 配置**：首次激活把 `serialagent-plus` 条目写入用户级
`mcp.json`（已存在的旧形态条目原地升级为下述形态，之后保持幂等，不会改动其他内容）。
条目缺失时的处理按 VS Code 版本区分：旧版（< 1.148，无 MCP 托管迁移）始终自动写回；
新版（≥ 1.148，MCP 管理可把文件式配置迁移到托管位置）为**一次性注入**——之后若你
手动删除该条目或 VS Code 将其迁移，插件不会再写回，避免产生重复条目。通常无需手动
操作——装好插件、打开 VS Code，AI 客户端即可发现 `serialagent-plus`。

如果需要手动配置（例如配置未生效、客户端不支持用户级 `mcp.json`、或改用其他客户端），
**推荐使用 stdio 方式**——配置完全静态（不含端口/token/路径），
可被 Settings Sync 跨设备同步而永不冲突：

> [!WARNING]
> **多窗口注意**：stdio 配置每次工具调用都重读发现文件，**始终连到最后启动的那个
> VS Code 窗口的 Bridge**。只开一个窗口时无感知；同时开多个窗口时，聊天里的 MCP
> 工具操作的是最后启动窗口的监视器——即使你在别的窗口提问。要精确控制某个窗口，
> 请用 HTTP 方式直连该窗口（见下文「备选：HTTP 方式」与「多窗口说明」）。

把下面这段提示词发给 AI：

```text
Hi，请帮我配置一个 MCP。MCP 的显示名称是 serialagent-plus，类型是 stdio，
完整的 JSON 格式如下：
{
  "command": "node",
  "args": [
    "-e",
    "const fs = require('fs');\nconst path = require('path');\nconst home = require('os').homedir();\n// 扩展根候选：稳定版 / Insiders / VSCodium（静态探测，跨设备一致）\nconst roots = ['.vscode', '.vscode-insiders', '.vscode-oss'].map((d) => path.join(home, d, 'extensions'));\nconst re = new RegExp('^fnote2030.serialagent-plus-(\\\\d+)\\\\.(\\\\d+)\\\\.(\\\\d+)$');\nlet candidates = [];\nfor (const extRoot of roots) {\n  let dirs = [];\n  try { dirs = fs.readdirSync(extRoot); } catch (err) {}\n  for (const d of dirs) {\n    const m = re.exec(d);\n    if (m) { candidates.push({ extRoot, dir: d, v: [Number(m[1]), Number(m[2]), Number(m[3])] }); }\n  }\n}\n// 语义化版本数值排序（字典序会把 1.0.10 排在 1.0.9 之前，选错旧版本）\ncandidates.sort((a, b) => {\n  for (let i = 0; i < 3; i++) {\n    const diff = a.v[i] - b.v[i];\n    if (diff) { return diff; }\n  }\n  return 0;\n});\nif (candidates.length === 0) {\n  console.error('[Serial Agent Plus] Extension not found under ' + roots.join(' ; ') + '. Install the extension or open VS Code once.');\n  process.exit(1);\n}\nconst latest = candidates[candidates.length - 1];\ntry {\n  require(path.join(latest.extRoot, latest.dir, 'dist', 'mcp-server.js'));\n} catch (err) {\n  console.error('[Serial Agent Plus] MCP server failed to start: ' + (err && err.message ? err.message : err));\n  process.exit(1);\n}"
      ]
}
```

说明：

- MCP 服务已并入插件（`dist/mcp-server.js` 随 VSIX 分发），**无需安装 npm 包**
- 这段配置 **100% 静态**：不含端口/token/绝对路径，多台设备使用同一账号时
  Settings Sync 同步不会产生冲突（所有设备配置逐字节相同）
- 端口与 token 由 stdio 进程每次调用时读取本机发现文件 `~/.serialagent-plus/bridge.json`
  （本机 Bridge、本机 token，设备间天然隔离）；Bridge 未运行时报错，打开 VS Code 自动恢复

**备选：HTTP 方式**（需要支持 Streamable HTTP 的客户端，如 VS Code Copilot）：

```text
Hi，请帮我配置一个 MCP。MCP 的显示名称是 serialagent-plus，类型是 HTTP。
配置步骤：
1. 读取 ~/.serialagent-plus/bridge.json（JSON），拿到其中的 port 与 token 字段
2. 配置 MCP：url 为 http://127.0.0.1:<port>/mcp，请求头 Authorization 值为 Bearer <token>
3. 如果连接失败，提示我先打开 VS Code（插件激活后 Bridge 才在运行）
```

- Bridge 端口与 token 每次启动都会变化，HTTP 配置需要跟着更新
  （stdio 方式无此问题，推荐优先）。两个可选设置项：`serialagent-plus.bridgeTokenLifetime`
  = `vscode-session` / `persistent` 时 token 窗口内 / 跨重启稳定，`serialagent-plus.bridgePort`
  固定端口（多窗口会冲突回退，不推荐）

**多窗口说明**（同时开多个 VS Code 窗口时）：

- 每个窗口的扩展宿主各起一个 Bridge（端口/token 独立、随机分配）
- **stdio 配置永远连到最后启动的那个 Bridge**（发现文件按最后写入者生效）。
  单窗口无感知；多窗口时聊天里的 MCP 工具操作的是最后启动窗口的监视器
- 要精确控制某个窗口：改用 HTTP 方式直连该窗口——从该窗口的
  `Serial Agent Plus Bridge` 输出频道抄下端口与 token 配置 `/mcp`
- 监视器列表跨窗口共享（按账号持久化）：任一窗口的增删/重命名会在窗口聚焦时
  自动同步到其他窗口；并发修改按监视器 id 合并保存，不会整份覆盖其他窗口的变更

### 第三步：把 Skill 喂给 AI

把这个 Skill 文件喂给 AI：

- [packages/serialagent-plus-skill/SKILL.md](packages/serialagent-plus-skill/SKILL.md)

推荐做法：

- 如果你的客户端支持 skill 安装，优先用客户端自己的 skill 机制安装它
- 如果当前客户端没有 skill 安装能力，也可以直接把 `SKILL.md` 内容喂给 AI

完成插件、MCP 和 Skill 之后，你就拥有了一条可复用的本地调试链路。很多场景只需要开环串口通信。

## 这条链路是怎么工作的

当这三步都完成后，你就拥有了这样一条链路：

```text
AI IDE / Agent Client
    -> MCP tools（stdio 启动器 或 /mcp HTTP 端点，两者工具一致）
    -> Serial Agent Plus VS Code Extension（Bridge 与 MCP 同进程）
    -> Serial Device
```

这意味着 AI 不只是“读说明文档”，而是能够通过 MCP tools 参与本地调试流程：

- 读取串口状态
- 观察 RX 日志
- 读取原始接收字节（`read_serial_hex`，与解码日志互不影响）
- 发送 TX 命令
- 基于证据形成调试结论

**端口与 token 的动态性**：Bridge 端口每次启动随机分配（多窗口安全），token 每次启动轮换
——两者都写入发现文件 `~/.serialagent-plus/bridge.json`。stdio 启动器每次工具调用重读该
文件，所以这些变化对客户端透明；HTTP 方式则需要按发现文件更新配置（也可用两个设置项
改造：`serialagent-plus.bridgeTokenLifetime` = `vscode-session`/`persistent` 让 token
窗口内/跨重启稳定，`serialagent-plus.bridgePort` 固定端口——固定端口在多窗口同时运行时会
冲突回退，不推荐）。

## 两个交付物

当前仓库发布 2 个强关联交付物，版本号统一为 **1.1.0**：

| 交付物 | 包名 / 标识 | 产物 |
| --- | --- | --- |
| VS Code 插件（含 MCP 服务） | `Fnote2030.serialagent-plus` | `serialagent-plus-<version>.vsix` |
| Skill | `serialagent-plus-skill`（仓库内 `private` 包） | `SKILL.md` + 提示词资源 |

### 1. Serial Agent Plus

这是主产品，也就是 VS Code 插件。它负责：

- 串口 UI
- 本地串口状态
- 日志缓冲
- Bridge 生命周期
- MCP 服务（`/mcp` 端点，Streamable HTTP）

源码：

- [packages/serialagent-plus](packages/serialagent-plus)

文档：

- [packages/serialagent-plus/README.md](packages/serialagent-plus/README.md)

### 2. Serial Agent Plus Skill

这是工作流增强层。它帮助 AI 或代理判断当前任务属于只读检查还是开环串口操作，并更稳定地使用插件和 MCP，但它本身不是运行时。

源码：

- [packages/serialagent-plus-skill](packages/serialagent-plus-skill)

文档：

- [packages/serialagent-plus-skill/README.md](packages/serialagent-plus-skill/README.md)

### MCP 工具定义源码（不再独立发布）

MCP 工具定义的单一事实来源保留在 [packages/serialagent-plus-mcp](packages/serialagent-plus-mcp)：
插件的 `/mcp` 端点与历史 stdio 入口共用这份定义，保证工具列表/参数一致。
npm 包 `@fnote2030/serialagent-plus-mcp` 已停止更新（`read_serial_hex` 等新工具只在
插件内置的 `/mcp` 提供），请改用上文「备选：HTTP 方式」的配置（或第一步的 stdio 配置）。

## 为什么是 2 个交付物，但仍然保留 1 个源码仓

`Serial Agent Plus` 需要同时服务三种使用方式：

- 开发者直接在 VS Code 中使用串口工作台
- AI Agent 通过 MCP 调用串口能力
- 团队或代理通过 Skill 复用同一套调试工作流

MCP 已并入插件进程后，交付物收敛为插件与 Skill 两个；不拆仓是因为：

- MCP 工具定义与插件 Bridge 强耦合（同一进程内互调）
- Skill 是工作流增强层，不是独立运行时
- 单仓更适合保持版本、README 和架构文档同步

## 仓库结构

```text
packages/
  serialagent-plus/          # VS Code 插件（串口 UI、Bridge + MCP 运行时）
  serialagent-plus-mcp/      # MCP 工具定义源码（插件 /mcp 与历史 stdio 共用）
  serialagent-plus-skill/    # Skill 工作流与提示词资源
tests/                       # Vitest 单元测试
tsconfig.base.json           # 各包共享的 TypeScript 配置
tsconfig.bridge.json         # 独立运行 Bridge 的人机联调脚本配置
vitest.config.ts
```

插件目录内部：

```text
packages/serialagent-plus/
  src/                       # 扩展宿主：串口、监视器、Bridge、终端会话
  media/                     # webview 资源：main.js / main.css / 共享纯逻辑模块
  image/README/              # 插件 README 截图
  .vscodeignore              # 打包排除规则（含原生 .node 的保留白名单）
  pack.js                    # 独立目录打包脚本（规避 npm workspace symlink 冲突）
```

## 开发命令

在仓库根目录安装依赖：

```bash
npm install
```

常用命令：

| 命令 | 作用 |
| --- | --- |
| `npm test` | 运行全部单元测试（Vitest） |
| `npm run test:watch` | 测试监听模式 |
| `npm run build --workspaces` | 构建插件（webpack）与 MCP（tsc） |
| `npm --workspace packages/serialagent-plus run build` | 只构建插件 |
| `npm --workspace packages/serialagent-plus run pack` | 打包 VSIX 到 `packages/serialagent-plus/` |
| `npm --workspace packages/serialagent-plus-mcp run build` | 只构建 MCP |

类型检查（三个配置彼此独立）：

```bash
npx tsc -p packages/serialagent-plus/tsconfig.json --noEmit
npx tsc -p packages/serialagent-plus-mcp/tsconfig.json --noEmit
npx tsc -p tsconfig.bridge.json --noEmit
```

本机调试插件：

```bash
code --extensionDevelopmentPath=packages/serialagent-plus
```

或在 VS Code 的 Run and Debug 中选择 `Run Serial Agent Plus Extension`。

> 测试必须与真实运行实例隔离：Bridge 发现文件默认写在 `~/.serialagent-plus/bridge.json`，
> 测试使用临时目录，不会覆盖本机正在运行的 Bridge。

## 常见问题

**只装插件能用吗？**

可以。插件本身是完整的串口工作台，MCP 与 Skill 只在需要 AI 参与时才配置。

**重启后监视器和串口配置还在吗？**

在。监视器列表、连接配置（端口/波特率/帧格式/流控）、发送历史都按监视器持久化。
保存的端口若已不存在，该监视器会清空端口并写入 `[WARN]` 日志（波特率等偏好保留）。
启动时是否自动连接由设置项 `serialagent-plus.autoConnectOnStartup` 控制，默认关闭。

**为什么浏览器直接打开 Bridge 会报 `AUTH_REQUIRED`？**

Bridge 是带 `Bearer Token` 认证的本地 API，不是网页。地址栏无法附加请求头，
因此这是预期结果；请用 PowerShell / curl / Postman 或 MCP 客户端访问。

**MCP 配置好了，但 tool 调用仍然失败？**

按顺序检查：插件是否已启动（Bridge 依赖插件）→ `~/.serialagent-plus/bridge.json` 是否存在
→ 监视器是否已连接端口（重载窗口后监视器默认断开，`/api/send` 会返回 `SERIAL_NOT_CONNECTED`）。

**能和上游 `Serial Agent` 同时安装吗？**

可以。扩展 ID、命令 ID、设置键（`serialagent-plus.*`）与发现文件路径都已与上游区分，互不冲突。

**从上游迁移过来需要注意什么？**

设置键全部改名，旧配置不会自动迁移；Keil 编译/烧录相关命令与 `F7` 绑定已移除。

## 关于修改与二次开发

本项目从初始化到功能迭代全程使用 AI 辅助开发（人工负责需求描述与验收），
并按"自用优先"的节奏维护，不承诺响应外部需求或合并外部改动。
如果你想调整功能，欢迎直接在源码基础上修改（fork 或本地改动都可以）；
同样可以借助 AI 在这份代码上继续演进——仓库结构见上文，
`npm test` 与三份类型检查命令可用于验证你的改动。

基于本项目的二次发布请遵循 [LICENSE](LICENSE)（MIT）并保留原始版权声明，
同时与上游 [Serial-Agent](https://github.com/Rance-OwO/Serial-Agent) 的发布标识区分开。

## License

See [LICENSE](LICENSE).
