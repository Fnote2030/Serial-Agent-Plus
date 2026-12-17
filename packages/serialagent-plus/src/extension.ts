import * as path from 'path';
import * as vscode from 'vscode';
import { BridgeServer } from './bridge-server';
import { MonitorHost } from './monitor-host';
import { SerialPanelProvider } from './serial-panel-provider';
import { ensureMcpJsonBootstrap } from './mcp-launcher';

const bridgeOutputChannel = vscode.window.createOutputChannel('Serial Agent Plus Bridge');
// eslint-disable-next-line @typescript-eslint/no-var-requires
const extensionPkgVersion: string = (require('../package.json') as { version: string }).version;

let monitorHost: MonitorHost;
let bridgeServer: BridgeServer;
let serialPanelProviderRef: SerialPanelProvider | undefined;
let statusBarItem: vscode.StatusBarItem;
let bridgeStatusBarItem: vscode.StatusBarItem;
let bridgeRunning = false;

function updateBridgeStatusBar(): void {
  if (bridgeRunning) {
    bridgeStatusBarItem.text = '$(broadcast) SA Bridge Ready';
    bridgeStatusBarItem.tooltip = `Serial Agent Plus Bridge: Running on port ${bridgeServer.port} (click to stop)`;
    bridgeStatusBarItem.backgroundColor = undefined;
    bridgeStatusBarItem.color = new vscode.ThemeColor('testing.iconPassed');
  } else {
    bridgeStatusBarItem.text = '$(circle-slash) SA Bridge Off';
    bridgeStatusBarItem.tooltip = 'Serial Agent Plus Bridge: Stopped (click to start)';
    bridgeStatusBarItem.backgroundColor = undefined;
    bridgeStatusBarItem.color = undefined;
  }
}

/** 状态栏聚合：Serial 已连接数/总数（点击 Quick Pick 切换监视器，P2 完善） */
function updateStatusBarAggregate(): void {
  if (!monitorHost) { return; }
  const infos = monitorHost.list();
  const connected = infos.filter((m) => m.connected).length;
  statusBarItem.text = `$(plug) Serial ${connected}/${infos.length}`;
  statusBarItem.tooltip = 'Serial Agent Plus: monitors connected (click to focus panel)';
  statusBarItem.backgroundColor = undefined;
}

/** 上下文键 serialagent-plus.monitorN：控制编辑器标题下拉里"Monitor N"项按已分配序号显示；
 * serialagent-plus.monitorNOpen：该监视器已展开在编辑器区（下拉里换用 ✓ 变体，
 * 与原生"启用预览编辑器"的 ✓ 语义对应）。
 * setContext 是异步广播：只在实际变化时写入，避免同键 false/true 竞态乱序。
 * 模块级缓存在 Reload（扩展宿主重启）后残留，而宿主重启会清空实际上下文——
 * activate 时强制重写一遍（缓存初值不可信） */
const _contextKeyCache = new Map<string, boolean>();

function setContextKey(key: string, value: boolean, force = false): void {
  if (!force && _contextKeyCache.get(key) === value) { return; }
  _contextKeyCache.set(key, value);
  void vscode.commands.executeCommand('setContext', key, value);
}

function syncMonitorContextKeys(force = false): void {
  const infos = monitorHost.list();
  const used = new Set(infos.map((m) => m.index));
  // 打开状态以工作台 tab 模型为准（onDidDispose 晚到不会让刚关闭的标签继续带 ✓）
  const openIds = serialPanelProviderRef ? serialPanelProviderRef.editorOpenMonitorIds() : [];
  const openByIndex = new Map<number, boolean>();
  for (const mid of openIds) {
    const info = infos.find((m) => m.id === mid);
    if (info) { openByIndex.set(info.index, true); }
  }
  for (let i = 1; i <= 10; i++) {
    setContextKey(`serialagent-plus.monitor${i}`, used.has(i), force);
    // ✓ 变体的显隐 = 该监视器是否已展开在编辑器区（真实状态）
    setContextKey(`serialagent-plus.monitor${i}Open`, openByIndex.get(i) === true, force);
  }
  // 下拉菜单"新增监视器"项的可见性：满 10 个时隐藏（与侧边栏 + 按钮禁用同规则）
  setContextKey('serialagent-plus.monitorLimitReached', infos.length >= 10, force);
}

/**
 * 上下文键 serialagent-plus.langZh：贡献式菜单的标题是静态声明（无法运行时改），
 * 中英两个标题变体各占一条菜单目、用本键互斥显隐——借原生菜单"条目按状态
 * 动态显隐"的机制模拟按语言显示（auto = 跟随 VS Code 显示语言）。
 */
function syncLanguageContextKey(force = false): void {
  const setting = vscode.workspace.getConfiguration('serialagent-plus').get<string>('language', 'auto');
  const lang = setting === 'zh-cn' || setting === 'en'
    ? setting
    : (vscode.env.language.toLowerCase().startsWith('zh') ? 'zh-cn' : 'en');
  setContextKey('serialagent-plus.langZh', lang === 'zh-cn', force);
}

export function activate(context: vscode.ExtensionContext) {
  bridgeStatusBarItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 101);
  bridgeStatusBarItem.command = 'serialagent-plus.toggleBridge';
  updateBridgeStatusBar();
  bridgeStatusBarItem.show();
  context.subscriptions.push(bridgeStatusBarItem);

  statusBarItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 100);
  statusBarItem.command = 'serialagent-plus.serialPanel.focus';
  updateStatusBarAggregate();
  statusBarItem.show();
  context.subscriptions.push(statusBarItem);
  context.subscriptions.push(bridgeOutputChannel);

  monitorHost = MonitorHost.create(context, (event) => {
    serialPanelProviderRef?.handleHostEvent(event);
    if (event.type === 'metas' || event.type === 'status') {
      updateStatusBarAggregate();
    }
    if (event.type === 'metas') {
      syncMonitorContextKeys();
    }
  });
  context.subscriptions.push(monitorHost);
  syncMonitorContextKeys(true);
  syncLanguageContextKey(true);

  // 多窗口监视器同步：窗口聚焦时从共享存储刷新（他窗的增删/重命名即时可见；
  // 保存侧由注册表按监视器 id 合并 + 删除墓碑，杜绝整份覆盖他窗变更）
  context.subscriptions.push(
    vscode.window.onDidChangeWindowState((state) => {
      if (state.focused) {
        monitorHost.refreshMonitors();
        // 共用快捷指令跨窗口同步：他窗修改过时广播最新列表（默认 shared 模式下
        // 监视器级同步覆盖不到该键；聚焦是唯一的可靠拉取时机）
        if (monitorHost.hasSharedQuickCommandsChanged()) {
          provider.handleSharedQuickCommandsSync();
        }
      }
    }),
  );

  // P3：bridge 按监视器路由（MonitorHost 实现 BridgeHost 接口）
  bridgeServer = new BridgeServer(monitorHost, bridgeOutputChannel, true, extensionPkgVersion);
  // 端口默认随机（多窗口安全：每窗口扩展宿主独立 Bridge）；stdio 启动器每次调用
  // 读发现文件（port/token），Bridge 重启对客户端透明，无需固定端口。
  // serialagent-plus.bridgePort 设置保留：非 0 时固定（不推荐，多窗口会冲突）。
  const bridgePort = vscode.workspace.getConfiguration('serialagent-plus').get<number>('bridgePort', 0);
  if (bridgePort > 0) {
    bridgeServer.setFixedPort(bridgePort);
  }
  // token 生命周期（bridge-session=每次启动轮换（默认）/ vscode-session / persistent）：
  // persistent 时 token 由 globalState 持久化（按机器+端口，HTTP mcp.json 可静态）；
  // vscode-session 时用窗口内内存缓存（扩展宿主随窗口启停：窗口内重启 Bridge 不变，
  // 重启 VS Code 后自然轮换——不能用 globalState，那会跨重启持久、跨窗口共享）；
  // bridge-session（默认）时每次 start 轮换——stdio 启动器每次调用重读发现文件，无需改配置
  const tokenLifetime = vscode.workspace
    .getConfiguration('serialagent-plus')
    .get<'bridge-session' | 'vscode-session' | 'persistent'>('bridgeTokenLifetime', 'bridge-session');
  bridgeServer.setTokenLifetime(tokenLifetime);
  let vscodeSessionToken = '';
  bridgeServer.setTokenGenerator((lifetime) => {
    if (lifetime === 'vscode-session') {
      // 窗口内一次（内存缓存）：随扩展宿主生命周期轮换
      if (!vscodeSessionToken) { vscodeSessionToken = require('crypto').randomUUID(); }
      return vscodeSessionToken;
    }
    // persistent：按机器+端口持久化（globalState，跨重启稳定）
    const key = `bridgeToken:${bridgePort}`;
    const existing = context.globalState.get<string>(key, '');
    if (existing) { return existing; }
    const token = require('crypto').randomUUID();
    void context.globalState.update(key, token);
    return token;
  });
  // MCP over Streamable HTTP 并入 Bridge 进程（/mcp）：支持 HTTP 传输的客户端直连
  try {
    bridgeServer.mountMcp(extensionPkgVersion);
  } catch (err) {
    bridgeOutputChannel.appendLine(
      `[Serial Agent Plus Bridge] MCP endpoint unavailable: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  // MCP stdio 稳定启动器（路径 A 最终形态）：mcp.json 条目 100% 静态且跨设备
  // 完全一致（node -e 内联引导：展开 home → 找最新版本插件 → require mcp-server.js），
  // Settings Sync 同步无冲突；端口/token 由进程运行时读本机 bridge.json，设备间隔离
  try {
    // mcp.json 写入本编辑器实际使用的 User 目录（globalStorageUri =
    // <用户数据目录>/User/globalStorage/<扩展id>，向上两级即 User 目录）：
    // 稳定版 / Insiders / VSCodium / 便携模式通吃，不做平台路径猜测
    const mcpJsonDir = path.resolve(context.globalStorageUri.fsPath, '..', '..');
    // state 传 globalState：一次性写入标记；vscodeVersion 决定缺失条目的处理规则
    // （低于 1.148 无托管迁移 → 始终自愈写回；新版 → 尊重删除/迁移）
    ensureMcpJsonBootstrap({
      logger: bridgeOutputChannel,
      userDir: mcpJsonDir,
      state: context.globalState,
      vscodeVersion: vscode.version,
    });
  } catch (err) {
    bridgeOutputChannel.appendLine(
      `[Serial Agent Plus MCP] stdio bootstrap failed: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  const provider = new SerialPanelProvider(context, monitorHost, () => { updateStatusBarAggregate(); }, bridgeOutputChannel);
  serialPanelProviderRef = provider;
  // 编辑器面板开/关时刷新上下文键（下拉菜单"已在编辑器区"变体依赖 monitorNOpen）
  provider.onEditorPanelsChanged = () => { syncMonitorContextKeys(); };
  // 标签关闭/移动即时反映到下拉菜单的 ✓ 标记：onDidDispose 在标签关闭时可能晚于
  // 用户再次展开菜单，订阅工作台标签/组事件兜底（任何标签布局变化都同步）。
  // 同时把 tab 模型变化交给 provider：记录当前激活的监视器，原生拆分新建空编辑器组时把该监视器标签移入新组
  // （表现为"右移/左移/上移/下移"而不是再复制一份视图；拖动 / 移动到其他编辑器组由工作台原生完成）
  context.subscriptions.push(
    vscode.window.tabGroups.onDidChangeTabGroups((event) => {
      provider.handleTabModelChanged(event.opened);
      syncMonitorContextKeys();
    }),
    vscode.window.tabGroups.onDidChangeTabs((event) => {
      provider.handleTabModelChanged(undefined, event.closed);
      syncMonitorContextKeys();
    }),
  );
  provider.handleTabModelChanged();
  // 面板未打开时（如仅经 MCP bridge 连接）也保证日志缓冲上限来自工作区设置
  provider.handleLogBufferConfigChange();
  // 快捷指令默认共用（quickCommandsScope=shared）：全局键为空时从第一个非空
  // 监视器桥接（老用户升级无缝；幂等）。需在任何 restoreState 发出前完成
  provider.handleQuickCommandsScopeChange(true);
  context.subscriptions.push(provider);
  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider(SerialPanelProvider.viewType, provider, {
      webviewOptions: { retainContextWhenHidden: true },
    }),
  );

  bridgeServer.setOnUiClear((monitorId) => {
    provider.clearMonitorLog(monitorId);
  });
  // 编辑器区面板随 VS Code 编辑器布局持久化（官方机制）：布局由工作台原子落盘，
  // 关闭标签即从布局移除，重启后不再恢复已关闭的面板；serializer 只负责重建内容，
  // 绑定的监视器 id 从 webview 内 setState 的 blob 读取
  context.subscriptions.push(
    vscode.window.registerWebviewPanelSerializer(SerialPanelProvider.panelViewType, {
      deserializeWebviewPanel: (panel, state) => provider.deserializePanel(panel, state),
    }),
  );
  // 上次保存的串口配置：设备已不在则重置端口；按设置决定是否自动连接（默认关闭）
  void provider.restoreSavedConnections();
  bridgeServer.start().then(() => {
    bridgeRunning = true;
    updateBridgeStatusBar();
    bridgeOutputChannel.appendLine(`[Serial Agent Plus Bridge] Token: ${bridgeServer.token}`);
  }).catch((err) => {
    bridgeRunning = false;
    updateBridgeStatusBar();
    bridgeOutputChannel.appendLine(`[Serial Agent Plus Bridge] Start failed: ${err}`);
    vscode.window.showWarningMessage('[Serial Agent Plus] Bridge Server failed to start. MCP integration unavailable.');
  });

  context.subscriptions.push(
    vscode.commands.registerCommand('serialagent-plus.addMonitor', () => {
      if (!monitorHost.registry.canCreate()) {
        vscode.window.showWarningMessage('[Serial Agent Plus] Monitor limit reached (10)');
        return;
      }
      monitorHost.createMonitor();
    }),
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('serialagent-plus.refreshPorts', async () => {
      await provider.refreshPortList({ forceFull: true });
    }),
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('serialagent-plus.toggleConnection', () => {
      const primary = monitorHost.primary().manager;
      if (primary.isConnected) {
        void vscode.commands.executeCommand('serialagent-plus.disconnect');
      } else {
        void vscode.commands.executeCommand('serialagent-plus.serialPanel.focus');
      }
    }),
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('serialagent-plus.disconnect', async () => {
      await monitorHost.primary().manager.disconnect();
    }),
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('serialagent-plus.clearLog', () => {
      const rt = monitorHost.primary();
      serialPanelProviderRef?.clearMonitorLog(rt.meta.id);
    }),
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('serialagent-plus.toggleBridge', async () => {
      if (bridgeRunning) {
        await bridgeServer.stop();
        bridgeRunning = false;
        updateBridgeStatusBar();
        bridgeOutputChannel.appendLine('[Serial Agent Plus Bridge] Stopped by user');
      } else {
        try {
          await bridgeServer.start();
          bridgeRunning = true;
          updateBridgeStatusBar();
          bridgeOutputChannel.appendLine(`[Serial Agent Plus Bridge] Restarted, Token: ${bridgeServer.token}`);
        } catch (err: unknown) {
          bridgeRunning = false;
          updateBridgeStatusBar();
          const msg = err instanceof Error ? err.message : String(err);
          vscode.window.showErrorMessage(`[Serial Agent Plus] Bridge Server failed to start: ${msg}`);
        }
      }
    }),
  );

  const openInTab = async () => {
    // 下拉菜单末尾项：Quick Pick 提供名称/连接状态等更详细的信息后打开到编辑器区
    const infos = monitorHost.list();
    const items = infos.map((info) => ({
      label: `$(${info.connected ? 'plug' : 'debug-disconnect'}) ${info.index}=${info.name}`,
      description: info.connected ? `Connected · ${info.port} @ ${info.baudRate}` : 'Disconnected',
      id: info.id,
    }));
    const picked = await vscode.window.showQuickPick(items, {
      placeHolder: 'Serial Monitors',
      matchOnDescription: true,
    });
    if (picked) {
      provider.openMonitorInEditor(picked.id);
    }
  };
  context.subscriptions.push(
    vscode.commands.registerCommand('serialagent-plus.openInTab', openInTab),
    vscode.commands.registerCommand('serialagent-plus.openInTabZh', openInTab),
  );

  // 编辑器选项卡栏下拉"Monitor N"项：按序号展开对应监视器（可见性由 serialagent-plus.monitorN 上下文键控制）。
  // 每序号注册中英两个命令（标题不同，行为一致）：菜单里两条目按 langZh 上下文键互斥显隐，
  // 模拟原生菜单的按语言显示（贡献点标题静态，无法运行时改）
  const openMonitorByIndex = (idx: number) => {
    const info = monitorHost.list().find((m) => m.index === idx);
    if (info) {
      provider.openMonitorInEditor(info.id);
    } else {
      vscode.window.showWarningMessage(`[Serial Agent Plus] Monitor ${idx} does not exist`);
    }
  };
  for (let index = 1; index <= 10; index++) {
    const idx = index;
    context.subscriptions.push(
      vscode.commands.registerCommand(`serialagent-plus.openMonitor${idx}`, () => openMonitorByIndex(idx)),
      vscode.commands.registerCommand(`serialagent-plus.openMonitor${idx}Zh`, () => openMonitorByIndex(idx)),
      // "已在编辑器区"变体：标题区分打开状态，行为一致（已打开则前置）
      vscode.commands.registerCommand(`serialagent-plus.openMonitor${idx}Open`, () => openMonitorByIndex(idx)),
      vscode.commands.registerCommand(`serialagent-plus.openMonitor${idx}ZhOpen`, () => openMonitorByIndex(idx)),
    );
  }

  // 下拉菜单"新增监视器"项：创建并直接在编辑器区打开（遵守 monitorOpenTarget 分组设置）
  const createMonitorInEditor = () => {
    if (!monitorHost.registry.canCreate()) {
      vscode.window.showWarningMessage('[Serial Agent Plus] Monitor limit reached (10)');
      return;
    }
    const created = monitorHost.createMonitor();
    provider.openMonitorInEditor(created.id);
  };
  context.subscriptions.push(
    vscode.commands.registerCommand('serialagent-plus.createMonitorInEditor', createMonitorInEditor),
    vscode.commands.registerCommand('serialagent-plus.createMonitorInEditorZh', createMonitorInEditor),
  );

  context.subscriptions.push(
    vscode.workspace.onDidChangeConfiguration((event) => {
      if (
        event.affectsConfiguration('serialagent-plus.portAutoRefresh')
        || event.affectsConfiguration('serialagent-plus.portRefreshIntervalMs')
        || event.affectsConfiguration('serialagent-plus.portRefreshMetadataIntervalMs')
      ) {
        provider.handlePortRefreshConfigChange();
      }
      if (
        event.affectsConfiguration('serialagent-plus.logBufferKB')
        || event.affectsConfiguration('serialagent-plus.logRenderLines')
      ) {
        provider.handleLogBufferConfigChange();
      }
      if (
        event.affectsConfiguration('serialagent-plus.quickCommandsScope')
      ) {
        provider.handleQuickCommandsScopeChange();
      }
      if (
        event.affectsConfiguration('serialagent-plus.collapseConfigOnConnect')
        || event.affectsConfiguration('serialagent-plus.confirmDeleteMonitor')
      ) {
        provider.handleUiOptionsChange();
      }
      if (event.affectsConfiguration('serialagent-plus.language')) {
        provider.handleLanguageChange();
        syncLanguageContextKey();
      }
    }),
  );
}

export async function deactivate(): Promise<void> {
  await bridgeServer?.stop();
  await monitorHost?.dispose();
}
