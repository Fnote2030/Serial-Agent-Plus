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

/** 上下文键 serialagent-plus.monitorN：控制编辑器标题下拉里"Monitor N"项按已分配序号显示 */
function syncMonitorContextKeys(): void {
  const used = new Set(monitorHost.list().map((m) => m.index));
  for (let i = 1; i <= 10; i++) {
    void vscode.commands.executeCommand('setContext', `serialagent-plus.monitor${i}`, used.has(i));
  }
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
  syncMonitorContextKeys();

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
    ensureMcpJsonBootstrap({ logger: bridgeOutputChannel, userDir: mcpJsonDir });
  } catch (err) {
    bridgeOutputChannel.appendLine(
      `[Serial Agent Plus MCP] stdio bootstrap failed: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  const provider = new SerialPanelProvider(context, monitorHost, () => { updateStatusBarAggregate(); }, bridgeOutputChannel);
  serialPanelProviderRef = provider;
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
  // 重启后恢复上次在编辑器区打开的监视器面板（在 bridge 启动前恢复，避免抢焦点）
  provider.restoreEditorPanels();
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

  context.subscriptions.push(
    vscode.commands.registerCommand('serialagent-plus.openInTab', async () => {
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
    }),
  );

  // 编辑器选项卡栏下拉"Monitor N"项：按序号展开对应监视器（可见性由 serialagent-plus.monitorN 上下文键控制）
  for (let index = 1; index <= 10; index++) {
    const idx = index;
    context.subscriptions.push(
      vscode.commands.registerCommand(`serialagent-plus.openMonitor${idx}`, () => {
        const info = monitorHost.list().find((m) => m.index === idx);
        if (info) {
          provider.openMonitorInEditor(info.id);
        } else {
          vscode.window.showWarningMessage(`[Serial Agent Plus] Monitor ${idx} does not exist`);
        }
      }),
    );
  }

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
      }
    }),
  );
}

export async function deactivate(): Promise<void> {
  await bridgeServer?.stop();
  await monitorHost?.dispose();
}
