# Serial Agent Plus MCP

English version: [README_EN.md](README_EN.md)

> **状态：停止更新（frozen）。** MCP 服务已并入 VS Code 插件——插件激活后 Bridge 在
> `/mcp` 端点直接提供 Streamable HTTP 形态的 MCP（工具列表含 `read_serial_hex` 等，
> 随插件即时更新）。请改用插件的 HTTP 配置（见 [根 README](../../README.md) 第二步）。
> npm 包 `@fnote2030/serialagent-plus-mcp` 不再发布新版本，且已发布的旧版不含新工具。
> 本仓库中的源码保留为 MCP 工具定义的**单一事实来源**：插件内置的 `/mcp` 端点与这个
> 历史 stdio 入口共用同一份 `registerTools`。

> **声明**：本包是 **Serial Agent Plus** 的 MCP 服务端。Serial Agent Plus 是 [Rance-OwO/Serial-Agent](https://github.com/Rance-OwO/Serial-Agent) 的非官方衍生版，主要增强串口功能；上游版权归原项目所有，本仓库保留原始版权声明。

`Serial Agent Plus MCP` 是 `Serial Agent Plus` 平台的 MCP 服务端。它通过 stdio 暴露串口相关工具，并把请求转发给 VS Code 插件 `Serial Agent Plus` 启动的本地 Bridge。

上游项目（原始项目）：

- <https://github.com/Rance-OwO/Serial-Agent>

这份 README 只讲 MCP。如果你需要：

- 产品总览，请看 [../../README.md](../../README.md)
- VS Code 插件说明，请看 [../serialagent-plus/README.md](../serialagent-plus/README.md)
- skill 说明，请看 [../serialagent-plus-skill/README.md](../serialagent-plus-skill/README.md)

## 运行模型

真实运行链路是：

```text
VS Code Extension -> local Bridge -> MCP -> AI IDE
```

这个 MCP 不是独立产品，必须配合 VS Code 插件 `Serial Agent Plus` 一起使用。插件负责：

- 串口连接状态
- 日志缓冲
- Bridge 生命周期

MCP 包本身只是 stdio 适配层，让 AI 客户端能够通过 MCP tools 调用这些能力。

## 包身份

- 产品名：`Serial Agent Plus MCP`
- 客户端 alias：`serialagent-plus-mcp`
- npm 包名：`@fnote2030/serialagent-plus-mcp`
- 作者：`Fnote2030`

## 安装与运行

### 推荐：通过 npm / npx 使用

```bash
npx -y @fnote2030/serialagent-plus-mcp
```

客户端配置示例：

```json
{
  "type": "stdio",
  "command": "npx",
  "args": ["-y", "@fnote2030/serialagent-plus-mcp"],
  "startup_timeout_sec": 15
}
```

### 从源码运行

在仓库根目录执行：

```bash
npm install
npm --workspace packages/serialagent-plus-mcp run build
npm --workspace packages/serialagent-plus-mcp run start
```

如果你需要直接运行版本化主产物，命名规则为：

```bash
node packages/serialagent-plus-mcp/dist/serialagent-plus-mcp-<package-version>.js
```

## 对插件的依赖

这个 MCP 服务端依赖 VS Code 插件侧的 Bridge。discovery 文件位置：

```text
~/.serialagent-plus/bridge.json
```

如果 Bridge 没启动，MCP 进程可能能启动，但 tools 调用会失败。

## Tools

当前工具面：

1. `get_serial_status`
2. `list_serial_ports`
3. `connect_serial`
4. `disconnect_serial`
5. `read_serial_log`
6. `send_serial_data`
7. `clear_serial_log`
8. `wait_for_output`
9. `send_and_wait`

## 发布顺序

推荐的公开顺序：

1. 先发布 VS Code 插件 `Serial Agent Plus`
2. 再发布 npm 包 `@fnote2030/serialagent-plus-mcp`
3. 最后再补 MCP Registry metadata

## 维护者备注

- 源码入口：`src/index.ts`
- 主产物：`dist/serialagent-plus-mcp-<version>.js`
- 兼容入口：`dist/index.js`
- 正式发布前建议先运行：

```bash
npm --workspace packages/serialagent-plus-mcp run build
cd packages/serialagent-plus-mcp
npm pack --dry-run
```
