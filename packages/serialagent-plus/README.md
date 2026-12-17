<p align="center">
  <img src="./media/SerialAgentPlus.png" alt="Serial Agent Plus logo" width="96" />
</p>

# Serial Agent Plus VS Code 插件

English version: [README_EN.md](README_EN.md)

> **声明**：本插件是 **Serial Agent Plus** 的 VS Code 扩展。Serial Agent Plus 是 [Rance-OwO/Serial-Agent](https://github.com/Rance-OwO/Serial-Agent) 的非官方衍生版，主要增强串口功能；上游版权归原项目所有，本仓库保留原始版权声明。

`Serial Agent Plus` 是一个面向嵌入式调试场景的 VS Code 插件。它把串口工作台和本地 Bridge 运行时收拢在同一个工作区里：既能手动完成串口调试，也能把同一套真实运行时暴露给 AI 客户端。

上游项目（原始项目）：

- [https://github.com/Rance-OwO/Serial-Agent](https://github.com/Rance-OwO/Serial-Agent)

> [!IMPORTANT]
> 只安装插件，也可以把它当作本地串口工作台使用。
> 若希望接上 AI 闭环，还需要继续配置 `Serial Agent Plus MCP` 和 `Serial Agent Plus Skill`：
> 插件负责本地运行时，MCP 负责把能力暴露给 AI，Skill 负责把工作流约束和使用规则喂给 AI。

## 这是什么插件

很多串口工具只解决两件事：看日志、发命令。`Serial Agent Plus` 在 VS Code 里把本地嵌入式调试链路上常见的几个环节合到一起：

- 串口连接、断开、日志观察、命令发送
- 本地 Bridge Server，供 `Serial Agent Plus MCP` 调用

只把它当作串口工作台时，插件可以独立使用；若要让 AI 访问同一套真实串口状态和日志缓冲，再继续把 `MCP` 和 `Skill` 接上。

## 适合什么场景

- 你只想在 VS Code 里完成串口连接、日志观察和命令发送
- 你希望让 AI 通过 MCP 调用真实的本地串口状态和日志缓冲，而不是只读文档
- 你希望把“观察日志 -> 发命令 -> 分析问题 -> 再验证”串成一条可复用工作流

## 它和 MCP / Skill 是什么关系

这三个部分的职责不同：

- 插件：本地运行时，负责串口、日志和 Bridge 生命周期
- MCP：工具暴露层，通过 stdio MCP tools 把插件能力提供给 AI 客户端
- Skill：工作流层，帮助 AI 选择正确工具、判断任务模式，并按证据汇报

它们组成的典型链路是：

```text
AI IDE / Agent Client
    -> Serial Agent Plus MCP
    -> Local Bridge
    -> Serial Agent Plus VS Code Extension
    -> Serial Device
```

如果你的目标只是“本地串口工具”，可以停在插件这一层。  
如果你的目标是“AI 参与真实调试闭环”，就需要把后两层一起接上。

## 插件里能直接做什么

### 多 Serial Monitor（最多 10 个）

- 标签栏管理多个 Serial Monitor：`Serial Monitor` 标题行右侧 `+` 新建（满 10 禁用）、标签 `×` 删除（静默断开；仅剩一个时不显示 ×）、双击标签重命名（唯一性校验）；标题行按 `序号=名称` 显示（与标签一致，序号不可改），双击标题行名称同样可重命名，重命名结果实时同步到标签、标题行与编辑器区面板标题
- 序号与默认标题均按最小空闲分配（`1=Serial Monitor1` 展示格式）；重命名后序号前缀保留，序号终身不变
- 每个监视器独立的连接配置、日志缓冲、发送历史、终端会话、触发发送规则与顺序发送行，以及各面板展开状态（配置抽屉/高级面板/历史下拉）；旧版全局快捷指令自动迁移到第一个监视器。快捷指令默认所有监视器**共用**一份（设置项 `serialagent-plus.quickCommandsScope` 可改为按监视器分别维护，切换模式时已有指令自动桥接）。同一端口被另一监视器占用时拒绝连接并指明占用者。监视器定义跨窗口共享：任一窗口的增删/重命名在窗口聚焦时同步到其他窗口，并发修改按监视器合并保存（删除经墓碑传播），互不整份覆盖
- 连接配置（端口/波特率/帧格式/流控等）按监视器持久化：重启后端口下拉仍选中上次使用的设备；设备已不在时清空端口并写入 `[WARN]` 日志（波特率等偏好保留，直接改选新设备即可）。是否在启动时自动连接由设置项 `serialagent-plus.autoConnectOnStartup` 控制（默认关闭）
- 侧边栏标签页与编辑器区面板是同一监视器的两个视口：日志与终端快照、发送草稿/历史、显示/发送/视图选项、串口配置表单、快捷指令与 `Cycle` 周期发送状态全部跨视口实时同步（周期发送定时器只在扩展宿主运行一份，两个视口同时打开也只按周期发送一次）
- 编辑器选项卡栏右侧的电路板图标（英文下提示为 `Serial Monitor`，中文下为 `串口监视器`，随 `serialagent-plus.language` / VS Code 显示语言切换）点击后直接在按钮下方弹出下拉菜单，按序号（`Monitor 1`…）列出所有监视器，选中即在编辑器区打开；菜单末尾的 `Select Serial Monitor...` 提供带名称与连接状态的详细列表（VS Code 贡献式菜单的条目文字是静态的，无法随重命名/连接状态变化，故详细信息放在该入口）；侧边栏中监视器标题行右侧按钮直接展开当前监视器（编辑器区面板内不显示）；打开位置由设置项 `serialagent-plus.monitorOpenTarget` 决定（`active` 当前编辑器组 / `beside` 右侧新组）；监视器标签可以像普通编辑器一样拖动 / 移动到其他编辑器组（每个监视器在编辑器区只有一个面板，拖动即移动、不会复制出第二份；对监视器标签使用原生「向右拆分」等拆分操作时，同样不会复制出第二份视图，而是把拆分前正在查看的监视器标签移入新建的编辑器组——效果等同向右/左/上/下移动；VS Code 内置菜单项的名称由 VS Code 决定，扩展无法改写）

### 串口工作台

- 在 VS Code 中直接连接和断开串口设备：监视器状态栏的 `Open` / `Close` 按钮切换连接，`Config` 抽屉里配置端口、波特率、校验、数据位、停止位与流控（抽屉默认收起，波特率提供 4800 / 9600 / 256000 / 921600 等常用值下拉）
- 在同一视图里查看 RX 日志并发送 TX 命令；日志工具条提供搜索过滤、`Freeze` 冻结、`Copy` 复制、`Save` 导出与一键清空，监视器状态栏实时显示 RX/TX 字节计数
- `Copy` / `Save` 为分体按键：左侧主键直接处理全部日志数据；右侧 `▾` 展开列表，可选择全部日志数据、日志区（只复制/保存日志区当前渲染的行，即经搜索过滤后的最近 `serialagent-plus.logRenderLines` 行，默认 1000 行；设为 `0` 时为整个日志缓冲）或原始接收字节（RX hex 块，复制/保存由扩展宿主完成，按 256 字节聚合成块）。下拉列表采用固定定位并优先向右下展开，视口内放不下时自动翻转或钳制在可见范围内
- 显示选项：`Time` 逐行时间戳（新建监视器默认启用）、`HEX Recv` HEX 接收显示、`Echo` 回显发送内容、`Auto Scroll` 自动跟随最新日志、`Wrap` HEX 空闲换行阈值、`Encoding` 编码切换（`UTF-8` / `GBK`，适配打印中文的固件）
- 发送区支持 `Hex` 发送、`End` 行尾（None/LF/CRLF/CR）、发送历史下拉（可点选复用、可单条删除）与 `Cycle` 周期发送（可指定 ms 周期，默认关闭；定时器在扩展宿主侧统一运行，多视口共享同一节拍）
- 回显格式统一为 `[时间] TX>> 内容`（时间戳在行首，手动发送 / 快捷指令 / `Cycle` 一致）；HEX 发送标注为 `[时间] TX HEX>> 11 22 33`（字节规范化成大写、两字符一组），`Echo` 关闭时不显示；MCP 发送的回显为 `MCP TX>> …` / `MCP TX HEX>> …`
- HEX 显示的空闲换行：字节间隔超过 `Wrap` 选项（默认 20ms，最低 1ms）即换行提交，不再按串口分块断行，同一连发数据的 hex 字节合并为一行；文本显示仍按 `\r\n` 换行，无 `\r\n` 的数据（提示符/回显）保持实时行
- `Ctrl+C`：日志区有选中文本时执行系统复制，无选中时才向设备发送 ETX 中断；取消选中不会把正在阅读的日志位置跳回最后一行（AutoScroll 只跟随新数据）
- 日志区 `Clear` 同时清空提交行、RX/TX 计数与终端实时行（文本模式下收到的无换行 HEX 数据不会残留在屏幕上）
- 日志缓冲上限通过 VS Code 设置项 `serialagent-plus.logBufferKB` 配置（KB，默认 1024=1MB，最大 10240=10MB），按 UTF-8 总字节数限制、超限从最旧端丢弃，日志区显示与扩展日志缓冲（Save/MCP 回看）共用；无换行的未完成行另受 1MB RX 字节缓冲保护
- `Save` 导出当前监视器日志：默认文件名 `serial-agent-plus-<监视器名>-<YYYYMMDDHHmmss>.log`（名称中的空格与非法字符转成 `-`，默认目录为工作区根目录），文件开头追加串口信息头（监视器、连接状态、端口、波特率、帧格式、流控、编码、RX/TX 字节数、导出时间、行数），随后是 `# ===== log data =====` 与日志正文；另存为对话框的按钮与文件类型名称随 `serialagent-plus.language` 切换（中文为「保存串口日志」/「日志文件」等）
- `Freeze` 冻结日志视图：冻结期间数据仍在后台累积但视图完全停住（便于阅读/复制定格画面，选中文本不会被新日志冲掉），`Resume` 后一次性刷新；选中文本期间视图同样暂停重建，保证 `Ctrl+C` 可复制
- 日志面板内置终端直连：点击日志区后，可打印字符进入本地输入行并直接拼接在设备实时提示符行后显示（如 `msh > ls▌`，无实时行时回退 `>` 前缀，不再单独显示一行），`Enter` 将整行连同 CR 发送给设备；支持 `Ctrl+V` / 右键菜单粘贴（由扩展侧读取剪贴板，制表符转空格、控制字符丢弃、单次上限 4096 字符；单行粘贴只填入输入行不执行，多行按行逐条提交，与逐行键入 + 回车一致）；`Tab`/`↑`/`↓`/方向键/Home/End/Del 等**控制键立即透传**对应字节序列（ESC[A/B 等）给设备；未连接时发送会自动按当前配置连接。`↑/↓` 历史召回与 `Tab` 补全通过设备 redraw 同步回本地输入行，此时设备编辑缓冲已持有该行——Enter 只补发 CR，本地改过则先退格清空设备行再整行发送，避免命令被设备追加成 `lsls`
- 发送框字符模式支持嵌入转义序列：`\r` `\n` `\t` `\x41` `\\` 会转换为对应字节发送
- 支持在侧边栏使用，也支持通过编辑器选项卡栏的 `Serial Monitor` 下拉打开到独立 Tab（两个视口共享同一监视器状态）

下图是串口面板本体。它既可以作为日常串口工具使用，也是整个 AI 调试链路的本地运行时入口。

<p align="left">
  <img src="./image/README/serial-monitor-panel.png" alt="串口面板截图" width="1600" />
</p>

### 本地 Bridge 运行时

- 插件启动本地 Bridge Server，供 `Serial Agent Plus MCP` 调用
- Bridge discovery 信息写入：

```text
~/.serialagent-plus/bridge.json
```

- 插件才是真正持有串口状态和日志缓冲的运行时
- 如果插件没有启动，即使 MCP 进程能起来，tool 调用仍然会失败

> [!WARNING]
> **多窗口现象**：每个 VS Code 窗口的扩展宿主各自启动一个 Bridge（端口/token 独立、
> 随机分配），发现文件 `bridge.json` 按"最后写入者"生效——stdio 方式的 MCP 每次工具
> 调用都会重读它，因此**始终路由到最后启动的那个窗口的 Bridge**。
> 只开一个窗口时无感知；同时开多个窗口时，AI 的工具调用操作的是最后启动窗口的
> 监视器，与你提问时所在的窗口无关（连接状态、日志、计数都是该窗口的实时数据）。
> 需要精确控制某个窗口：从该窗口的 `Serial Agent Plus Bridge` 输出频道抄下端口与
> token，用 HTTP 直连它的 `/mcp` 端点（详见根 README 的「多窗口说明」）。

如果你后面要接 AI 闭环，这个 Bridge 是关键中间层。  
它不是给浏览器地址栏直接访问的普通网页，而是一个带认证的本地 API 运行时。

状态栏左侧还有两个常驻入口：`$(plug) Serial <已连接>/<总数>` 点击可聚焦面板，`$(broadcast) SA Bridge Ready` / `$(circle-slash) SA Bridge Off` 点击可启停 Bridge。

## 安装

### 方式 1：Marketplace 安装

如果你通过 Visual Studio Marketplace 安装本插件，直接搜索 `Serial Agent Plus` 即可。

这条路径适合普通使用者，也是最省事的安装方式。


### 方式 2：安装 VSIX

如果你拿到的是 Release 页面里的 `.vsix` 文件，可以直接在 VS Code 里安装。

在 VS Code 界面中安装：

1. 打开 `Extensions` 视图
2. 点击右上角 `...`
3. 选择 `Install from VSIX...`
4. 选中下载好的 `.vsix` 文件并完成安装

或者使用命令行：

```bash
code --install-extension serialagent-plus-<version>.vsix
```

这条路径适合：

- 你使用仓库 Release 产物
- 你想安装某个固定版本
- Marketplace 还未更新到你想要的版本

### 方式 3：从源码构建

在仓库根目录执行：

```bash
npm install
npm --workspace packages/serialagent-plus run build
npm --workspace packages/serialagent-plus run pack
```

打包后的 VSIX 会输出到 `packages/serialagent-plus/`。

这条路径适合：

- 你正在开发或验证插件
- 你想安装本地源码对应的最新构建结果

## 快速开始

### 路径 1：把它当作本地串口工作台

这是最短路径。你不需要先配置 MCP，也不需要先配置 Skill。

1. 点击 VS Code 活动栏的 `Serial Agent Plus` 图标打开 `Serial Monitor` 视图
2. 展开 `Config` 抽屉，选择端口与波特率（可选校验、数据位、停止位与流控）
3. 点击监视器状态栏右侧的 `Open` 建立串口连接
4. 在日志区观察 RX 输出（可用搜索过滤、`Freeze` 冻结、`Copy` / `Save` 导出）
5. 在发送区输入内容并点击 `Send`，或直接点击日志区用内置终端逐字发送
6. 需要独立窗口时，点击编辑器选项卡栏右侧的 `Serial Monitor` 图标，在下拉里选择要打开的监视器

常见命令（命令面板 `Ctrl+Shift+P`）：

- `Select Serial Monitor...`：带名称与连接状态选择监视器并打开到编辑器区
- `Refresh Serial Ports`
- `Disconnect Serial Port`
- `Clear Serial Log`
- `Toggle Serial Connection`
- `Toggle MCP Bridge Server`

如果你的目标只是串口连接、日志观察和发命令，到这里就已经可以开始使用。

### 路径 2：把 AI 闭环一起接上

如果你希望 AI 真正调用本地串口状态和日志缓冲，而不是只读 README 或猜测日志，你需要继续完成 `Bridge -> MCP -> Skill` 这条链路。

#### 第一步：先确保插件已经在运行

这是整个闭环的前提。  
插件必须先启动，因为 Bridge、本地串口状态和日志缓冲都由插件持有。

你可以先完成下面任一动作：

- 点击活动栏的 `Serial Agent Plus` 图标，打开 `Serial Monitor` 视图
- 通过命令面板执行 `Select Serial Monitor...` 打开任意监视器到编辑器区

#### 第二步：确认本地 Bridge 已经启动

插件启动本地 Bridge 后，会写入发现文件：

```text
~/.serialagent-plus/bridge.json
```

在 Windows 上通常对应：

```text
C:\Users\<你的用户名>\.serialagent-plus\bridge.json
```

这个文件里会包含当前 Bridge 的：

- `port`
- `token`
- `pid`
- `startedAt`

它的作用不是“让你手工改配置”，而是让 `Serial Agent Plus MCP` 知道当前应该连接哪个本地 Bridge 实例。

#### 第三步：理解为什么浏览器直接打开 Bridge 会报 `AUTH_REQUIRED`

很多人第一次会直接访问：

```text
http://127.0.0.1:<port>/api/status
```

然后看到类似：

```json
{"success":false,"error":{"code":"AUTH_REQUIRED","message":"Missing Authorization header"}}
```

这不是故障，恰恰说明 Bridge 已经在运行。  
原因是：Bridge 不是普通网页，而是一个需要 `Bearer Token` 的本地 API。

也就是说：

- 浏览器地址栏直接打开：只能看到 `AUTH_REQUIRED`（地址栏无法附加请求头）
- PowerShell / curl / Postman / Apifox：可以带 token 调试
- MCP 客户端：本质上也是先读 `bridge.json` 再带 token 访问

#### 第四步：配置 `Serial Agent Plus MCP`

推荐继续阅读：

- [../serialagent-plus-mcp/README.md](../serialagent-plus-mcp/README.md)
- [../../README.md](../../README.md)

最常见的 MCP 配置示例是：

```json
{
  "type": "stdio",
  "command": "npx",
  "args": ["-y", "@fnote2030/serialagent-plus-mcp"]
}
```

这段配置的含义是：

- MCP 进程通过 stdio 与 AI 客户端通讯
- MCP 进程启动后，会读取 `~/.serialagent-plus/bridge.json`
- 它再把工具调用转发给插件启动的本地 Bridge

如果插件没启动，可能会出现“看起来 MCP 已经配置好了，但工具调用还是失败”的情况。  
这通常不是 MCP 逻辑坏了，而是插件侧本地运行时没有准备好。

#### 第五步：把 `Serial Agent Plus Skill` 喂给 AI

推荐继续阅读：

- [../serialagent-plus-skill/README.md](../serialagent-plus-skill/README.md)
- [../serialagent-plus-skill/SKILL.md](../serialagent-plus-skill/SKILL.md)

`Skill` 的作用不是提供运行时能力，而是帮助 AI 更稳定地使用这套 MCP 工具。  
例如它会帮助 AI 判断：

- 当前是只读检查
- 还是开环串口交互

如果你的 AI 客户端支持 skill 安装，优先走客户端自己的安装机制。  
如果客户端不支持 skill 安装，也可以直接把 `SKILL.md` 内容喂给模型。

#### 第六步：做一次最小闭环验证

当插件、MCP、Skill 都到位后，推荐做一次最小验证，而不是直接上复杂任务。

一个典型的最小验证目标是：

1. 确认插件已打开
2. 确认 Bridge 发现文件存在
3. 让 AI 通过 MCP 查看当前串口状态
4. 让 AI 列出串口
5. 如有需要，连接串口
6. 发送一个简单命令并等待响应

这一步的意义是确认：AI 看到的不是一套模拟环境，而是和你在 VS Code 里使用的是同一套真实运行时。

## 常见问题

### 1. 为什么浏览器直接打开 Bridge 会报 `AUTH_REQUIRED`

因为 Bridge 是带认证的本地 API，不是公开网页。  
直接访问时没有带 `Authorization: Bearer <token>`，所以会返回认证错误。这通常说明服务是活着的，而不是坏了。

### 2. 为什么 MCP 已经配置好了，但 tool 调用还是失败

常见原因是插件没有启动，或者插件启动后 Bridge 还没准备好。  
MCP 本身只是工具暴露层，真正持有串口状态和日志缓冲的是插件侧本地运行时。

### 3. 多个 VS Code 窗口时，为什么 AI 读到的状态和我在看的窗口对不上

stdio 方式的 MCP 每次工具调用都重读 `bridge.json`，而该文件按"最后写入者"生效，
所以**始终路由到最后启动的那个窗口的 Bridge**——AI 读到的是那个窗口的实时状态，
与你提问时所在的窗口无关。这不是数据缓存或串数据：连接状态、日志、计数都是
目标窗口的实时数据；监视器列表则跨窗口共享（聚焦时同步）。

要精确控制某个窗口：从该窗口的 `Serial Agent Plus Bridge` 输出频道抄下端口与
token，让 AI 用 HTTP 直连该窗口的 `http://127.0.0.1:<port>/mcp`。

### 4. `bridge.json` 不存在怎么办

先确认：

- VS Code 已打开
- 插件已安装并激活
- 你已经打开过 `Serial Agent Plus` 面板或让扩展正常启动

如果发现文件不存在，通常说明 Bridge 还没起来，而不是 MCP 文档写错了。

### 5. 我只想把它当串口工具用，还需要配 MCP 和 Skill 吗

不需要。  
如果你只做本地串口连接、日志观察和命令发送，插件本身就够了。

### 6. 侧边栏面板和编辑器区面板有什么区别

它们只是同一监视器的两个视口：日志与终端状态、发送草稿与历史、各类选项、串口配置表单、快捷指令与 `Cycle` 周期发送状态都会实时同步；周期发送定时器只在扩展宿主运行一份，两个视口同时打开也只按周期发送一次。编辑器区面板隐藏了标签栏与"在编辑器区打开"按钮，侧边栏则保留多监视器标签管理。

## 设置项

| 设置 | 默认值 | 说明 |
| --- | --- | --- |
| `serialagent-plus.portAutoRefresh` | `true` | 面板可见时自动刷新串口列表 |
| `serialagent-plus.portRefreshIntervalMs` | `3000` | 自动刷新轮询间隔（1000–30000 ms） |
| `serialagent-plus.portRefreshMetadataIntervalMs` | `30000` | Windows 下刷新友好端口名的间隔（≥5000 ms） |
| `serialagent-plus.logBufferKB` | `1024` | 日志缓冲上限（KB，最大 10240），日志区与 Save/MCP 回看共用。全局设置：MCP `update_monitor_config` 传 `logBufferKB` 也是改这个全局值（对所有监视器生效），不按监视器持久化 |
| `serialagent-plus.quickCommandsScope` | `shared` | 快捷指令维护模式：`shared` 所有监视器共用一份（任一处的编辑对全部生效）；`per-monitor` 每个监视器独立维护。切换时已有指令自动桥接 |
| `serialagent-plus.monitorOpenTarget` | `active` | 在编辑器区打开监视器的位置：`active` 当前编辑器组 / `beside` 右侧新组 |
| `serialagent-plus.collapseConfigOnConnect` | `false` | 连接成功（断开→连接）时自动收起 Config 抽屉；默认关闭，打开串口不会改变当前布局 |
| `serialagent-plus.autoConnectOnStartup` | `false` | 启动时自动连接各监视器上次保存的端口；设备已不在的监视器不连接（端口会被清空）；默认关闭 |

## 更多文档入口

如果你需要的不只是插件本身，而是完整的本地 AI 调试链路，可以继续阅读：

- 项目总览：[../../README.md](../../README.md)
- MCP 文档：[../serialagent-plus-mcp/README.md](../serialagent-plus-mcp/README.md)
- Skill 文档：[../serialagent-plus-skill/README.md](../serialagent-plus-skill/README.md)

## 开发说明

- 主入口：`src/extension.ts`（命令、状态栏、状态聚合）
- 监视器宿主：`src/monitor-host.ts`（每监视器运行时、周期发送、事件广播）
- 监视器注册表：`src/monitor-registry.ts`（序号/命名分配、配置与发送历史持久化）
- 串口运行时：`src/serial-manager.ts`（连接、日志缓冲、HEX/文本解码）
- 终端会话：`src/terminal-session.ts`（本地行编辑、粘贴、设备行对齐与 redraw 同步）
- Webview 协调器：`src/serial-panel-provider.ts`（视口初始化、跨视口同步、日志导出）
- 端口自动刷新：`src/port-auto-refresh.ts`
- Bridge 服务：`src/bridge-server.ts`
- 编解码：`src/text-codec.ts`（UTF-8 / GBK）
- 前端资源：`media/main.js`、`media/main.css`、`media/terminal-device-line.js`（与扩展侧共用的终端行模拟）
- 图标：`media/SerialAgentPlus.png`（扩展图标）、`media/SerialAgentPlus_icon.svg`（活动栏图标）、`media/SerialAgentPlus_logo.svg`（图标设计源文件，不打包）

构建与打包（在仓库根目录执行）：

```bash
npm test
npm --workspace packages/serialagent-plus run build
npm --workspace packages/serialagent-plus run pack
```

`run pack` 会在 `packages/serialagent-plus/` 下生成 `serialagent-plus-<version>.vsix`。
