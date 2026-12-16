import * as crypto from 'crypto';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';
import { MonitorHost, MonitorHostEvent, MonitorViewInfo } from './monitor-host';
import { PortAutoRefresh } from './port-auto-refresh';
import { PortInfo, SerialConfig } from './types';

// 与 webview 共用的 HEX 回显格式化（纯函数 UMD 模块）
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { normalizeHexInput } = require('../media/hex-format.js') as {
  normalizeHexInput: (text: string) => string;
};

// 与 webview 共用的面板 i18n（纯函数 UMD 模块）：高级显示面板 + 语言解析
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { resolveLanguage, t: panelT } = require('../media/i18n.js') as {
  resolveLanguage: (setting: string, envLanguage: string | undefined) => 'zh-cn' | 'en';
  t: (lang: 'zh-cn' | 'en', key: string) => string;
};

type PanelLanguage = 'zh-cn' | 'en';

const DEFAULT_BAUDRATES = [
  4800, 9600, 19200, 38400, 57600, 74880,
  115200, 230400, 256000, 460800, 921600,
  1000000, 1500000, 2000000, 4500000,
];

const MAX_SEND_HISTORY = 20;
const MAX_SERIAL_PROFILES = 10;
/** 编辑器区已打开监视器面板的持久化键（重启后恢复） */
const OPEN_PANELS_KEY = 'openEditorMonitors';

interface SerialProfile {
  id: string;
  name: string;
  config: SerialConfig;
}

export type AccordionPanel = 'monitor';

interface SerialPanelUiState {
  normalSendHeight?: number;
}

/** 视口日志条的显示条目（时间戳已格式化，回放时原样追加） */
interface LogSnapshotEntry {
  text: string;
  kind: 'text' | 'echo';
}

interface LogRing {
  entries: LogSnapshotEntry[];
  bytes: number;
}

export class SerialPanelProvider implements vscode.WebviewViewProvider, vscode.Disposable {
  public static readonly viewType = 'serialagent-plus.serialPanel';
  public static readonly panelViewType = 'serialagent-plus.serialPanel.tab';

  private _view?: vscode.WebviewView;
  /** 编辑器区面板注册表：panel → 绑定的 monitorId（空串 = 未指定，默认第一个） */
  private readonly _panels = new Map<vscode.WebviewPanel, string>();
  private readonly _portAutoRefresh: PortAutoRefresh;
  /** 每监视器最近一次广播的 UI 状态（新视口打开时随 restoreState 下发） */
  private readonly _uiStates = new Map<string, Record<string, unknown>>();
  /** 每监视器日志区显示内容（新视口打开时回放，保证两个视口日志一致） */
  private readonly _logRings = new Map<string, LogRing>();
  /** 上次保存的端口是否已校验（每次会话只做一次：运行中拔插不清配置，重插后仍可用同一端口） */
  private _savedPortChecked = false;

  constructor(
    private readonly _context: vscode.ExtensionContext,
    private readonly _host: MonitorHost,
    private readonly _onStatusChange: (connected: boolean, portPath?: string, baudRate?: number) => void,
    private readonly _outputChannel?: { appendLine(message: string): void },
  ) {
    this._portAutoRefresh = new PortAutoRefresh(
      this._host.primary().manager,
      (ports) => {
        this.postMessage({ type: 'updatePorts', ports });
      },
    );
  }

  /** MonitorHost 事件 → 组播到所有视口（侧边栏 + 编辑器面板） */
  public handleHostEvent(event: MonitorHostEvent): void {
    switch (event.type) {
      case 'metas': {
        // 监视器元数据 + 各自的配置与触发/顺序/快捷指令规则：新监视器（本窗/他窗
        // 新建）的桶据此补水——切换时表单与规则显示它自己的状态（新建 = 默认），
        // 而不是沿用当前监视器的表单值；另一窗口的规则修改也随广播同步（webview
        // 端有"正在编辑的行不覆盖"保护）
        const rules: Record<string, { triggers: unknown[]; sequences: unknown[]; quickCommands: unknown[] }> = {};
        for (const m of event.monitors) {
          const meta = this._host.registry.get(m.id);
          if (meta) {
            rules[m.id] = {
              triggers: meta.triggers,
              sequences: meta.sequences,
              quickCommands: meta.quickCommands,
            };
          }
        }
        const monitors = event.monitors.map((m) => {
          const rt = this._host.runtime(m.id);
          return rt ? { ...m, config: rt.manager.config } : m;
        });
        this.postMessage({ type: 'monitorsChanged', monitors, rules });
        // 重命名刷新面板标题；被删除监视器的编辑器面板同步关闭
        const alive = new Set(event.monitors.map((m) => m.id));
        for (const id of [...this._logRings.keys()]) {
          if (!alive.has(id)) { this._logRings.delete(id); }
        }
        for (const [panel, mid] of [...this._panels]) {
          if (mid && !alive.has(mid)) {
            panel.dispose();
          } else if (mid) {
            this._refreshPanelTitle(panel, mid);
          }
        }
        break;
      }
      case 'status':
        this.postMessage({
          type: 'updateStatus',
          monitorId: event.monitorId,
          connected: event.connected,
          port: event.port,
          baudRate: event.baudRate,
          parity: this._host.runtime(event.monitorId)?.manager.config.parity ?? 'none',
        });
        this._onStatusChange(event.connected, event.port, event.baudRate);
        break;
      case 'logLines':
        for (const line of event.lines) {
          this._appendLogRing(event.monitorId, this._prefixTimestamp(event.monitorId, line), event.kind);
        }
        this.postMessage({ type: 'logLines', monitorId: event.monitorId, lines: event.lines, kind: event.kind });
        break;
      case 'terminalState':
        this.postMessage({ type: 'terminalState', monitorId: event.monitorId, state: event.state });
        break;
      case 'counters':
        this.postMessage({ type: 'updateCounters', monitorId: event.monitorId, rx: event.rx, tx: event.tx });
        break;
      case 'error':
        this._appendLogRing(event.monitorId, `[ERROR] ${event.message}`, 'echo');
        this.postMessage({ type: 'appendError', monitorId: event.monitorId, message: event.message });
        break;
      case 'clearScreen':
        this._clearLogRing(event.monitorId);
        this.postMessage({ type: 'clearScreen', monitorId: event.monitorId });
        break;
      case 'terminalConnectRequest': {
        // 终端在未连接时按键：按该监视器当前配置发起连接，连接成功后由 host 排空待发字节
        const rt = this._host.runtime(event.monitorId);
        if (rt && !rt.manager.isConnected) {
          void this._host.connect(event.monitorId, rt.meta.config);
        }
        break;
      }
      case 'periodicState':
        this.postMessage({
          type: 'periodicState',
          monitorId: event.monitorId,
          enabled: event.enabled,
          intervalMs: event.intervalMs,
        });
        break;
      case 'logBuffer': {
        // 全局日志缓冲上限变化（工作区设置或 MCP update_monitor_config）：
        // manager 已由 host 统一应用，这里按新上限裁剪回放环并推送所有 webview
        const limit = event.kb * 1024;
        for (const ring of this._logRings.values()) {
          while (ring.entries.length > 1 && ring.bytes > limit) {
            const oldest = ring.entries.shift();
            if (!oldest) { break; }
            ring.bytes -= Buffer.byteLength(oldest.text, 'utf8');
          }
        }
        this.postMessage({ type: 'updateLogBuffer', logBufferKB: event.kb, logRenderLines: this._readLogRenderLines() });
        break;
      }
      case 'sequenceState':
        this.postMessage({ type: 'sequenceState', monitorId: event.monitorId, running: event.running });
        break;
      case 'periodicTick': {
        if (event.echo) {
          // 周期发送回显行也进日志环：新视口回放时与已有视口一致
          // 时间戳在行首、HEX 发送用 TX HEX>> 与文本发送区分
          const echoBody = event.hexSend
            ? `TX HEX>> ${normalizeHexInput(event.payload)}`
            : `TX>> ${event.payload}`;
          this._appendLogRing(
            event.monitorId,
            this._prefixTimestamp(event.monitorId, echoBody),
            'echo',
          );
        }
        this.postMessage({
          type: 'periodicTick',
          monitorId: event.monitorId,
          text: event.text,
          payload: event.payload,
          hexSend: event.hexSend,
          echo: event.echo,
        });
        // 发送历史由宿主统一维护（节拍内文本不变时不写全局状态、不广播）
        const meta = this._host.registry.get(event.monitorId);
        if (meta && meta.sendHistory[0] !== event.text) {
          const history = [
            event.text,
            ...meta.sendHistory.filter((item) => item !== event.text),
          ].slice(0, MAX_SEND_HISTORY);
          this._host.registry.updateSendHistory(event.monitorId, history);
          this.postMessage({ type: 'sendHistorySync', monitorId: event.monitorId, history });
        }
        break;
      }
    }
  }

  dispose(): void {
    this._portAutoRefresh.dispose();
    for (const d of this._webviewDisposables.values()) { d.dispose(); }
    this._webviewDisposables.clear();
  }

  public resolveWebviewView(
    webviewView: vscode.WebviewView,
    _context: vscode.WebviewViewResolveContext,
    _token: vscode.CancellationToken,
  ) {
    this._view = webviewView;

    webviewView.webview.options = {
      enableScripts: true,
      localResourceRoots: [this._context.extensionUri],
    };
    webviewView.webview.html = this._getHtmlForWebview(webviewView.webview);

    this._initializeView(webviewView.webview);

    webviewView.onDidChangeVisibility(() => {
      this._updatePortRefreshVisibility();
    });
    if (webviewView.visible) {
      this._updatePortRefreshVisibility();
    }
  }

  public resolveWebviewPanel(panel: vscode.WebviewPanel, monitorId?: string): void {
    const boundMonitorId = monitorId ?? '';
    this._panels.set(panel, boundMonitorId);
    panel.webview.options = {
      enableScripts: true,
      localResourceRoots: [this._context.extensionUri],
    };
    // 面板视图：隐藏标签栏管理组件（仅展示绑定的监视器）
    panel.webview.html = this._getHtmlForWebview(panel.webview, !!boundMonitorId);

    this._initializeView(panel.webview, boundMonitorId || undefined);

    panel.onDidChangeViewState(() => {
      this._updatePortRefreshVisibility();
    });
    if (panel.visible) {
      this._updatePortRefreshVisibility();
    }

    panel.onDidDispose(() => {
      this._panels.delete(panel);
      // 撤销该面板 webview 的消息监听并从持有表移除：否则 Map 累积已销毁的
      // webview（含监听器闭包及捕获的 provider）造成整会话泄漏
      this._webviewDisposables.get(panel.webview)?.dispose();
      this._webviewDisposables.delete(panel.webview);
      this._persistOpenPanels();
      this._updatePortRefreshVisibility();
    });

    if (boundMonitorId) {
      this._refreshPanelTitle(panel, boundMonitorId);
      this._persistOpenPanels();
    }
  }

  /** 记录当前在编辑器区打开的监视器（重启后恢复；只保存绑定了监视器的面板） */
  private _persistOpenPanels(): void {
    const entries = [...this._panels.entries()]
      .filter(([, id]) => !!id)
      .map(([panel, id]) => ({ id, viewColumn: panel.viewColumn as number | undefined }));
    void this._context.workspaceState?.update(OPEN_PANELS_KEY, entries);
  }

  /** 重启后恢复上次在编辑器区打开的监视器（不抢焦点，列号失效时回退当前组） */
  public restoreEditorPanels(): void {
    const saved = this._context.workspaceState?.get<Array<{ id?: unknown; viewColumn?: unknown }>>(
      OPEN_PANELS_KEY,
      [],
    ) ?? [];
    const groupCount = vscode.window.tabGroups?.all?.length ?? 0;
    const openIds = new Set([...this._panels.values()]);
    for (const entry of saved) {
      const monitorId = typeof entry?.id === 'string' ? entry.id : '';
      if (!monitorId || openIds.has(monitorId) || !this._host.registry.get(monitorId)) {
        continue;
      }
      const savedColumn = typeof entry.viewColumn === 'number' ? entry.viewColumn : 0;
      // 只有列号仍落在现有编辑器组内才复用，否则回退到当前组（避免凭空多开分组）
      const viewColumn = savedColumn >= 1 && savedColumn <= groupCount
        ? (savedColumn as vscode.ViewColumn)
        : vscode.ViewColumn.Active;
      this._createPanel(monitorId, { viewColumn, preserveFocus: true });
      openIds.add(monitorId);
    }
  }

  /**
   * 启动时恢复上次保存的连接配置：
   * 1. 校验各监视器保存的端口，设备已不在则清空端口（其余参数保留，可直接改选新设备）；
   * 2. 按 `serialagent-plus.autoConnectOnStartup` 决定是否自动连接（默认关闭）。
   * 只扫描一次串口列表（Windows 上带友好名的全量扫描要起 PowerShell，不能两次启动都跑）。
   */
  public async restoreSavedConnections(): Promise<void> {
    const ports = await this._listAvailablePorts();
    await this.validateSavedPorts(ports);
    await this.autoConnectOnStartup(ports);
  }

  /**
   * 校验上次保存的端口是否仍存在（每次会话只执行一次）。
   * 设备已拔掉的监视器清空端口并写入警告日志；已连接/未保存端口/扫描失败的监视器不动。
   * @param ports 已扫描到的端口列表；`null` 表示扫描失败，`undefined` 表示需要自行扫描
   */
  public async validateSavedPorts(ports?: PortInfo[] | null): Promise<void> {
    if (this._savedPortChecked) { return; }
    const availablePorts = ports === undefined ? await this._listAvailablePorts() : ports;
    if (!availablePorts) { return; } // 扫描失败：保留配置，不误清
    this._savedPortChecked = true;
    const available = new Set(availablePorts.map((port) => port.path));
    for (const info of this._host.list()) {
      const rt = this._host.runtime(info.id);
      if (!rt || rt.manager.isConnected) { continue; }
      const saved = rt.manager.config.port;
      if (!saved || available.has(saved)) { continue; }
      // 只清端口：波特率/帧格式/流控是用户的通用偏好，换个设备通常仍然适用
      this._host.updateMonitorConfig(info.id, { port: '' });
      this.postMessage({ type: 'settingsSync', monitorId: info.id, settings: { port: '' } });
      rt.manager.injectLog(`[WARN] Saved port ${saved} is no longer available, serial config reset\n`);
    }
  }

  /**
   * 启动时自动连接（默认关闭）：只连接保存端口仍存在且当前未连接的监视器。
   * @param ports 已扫描到的端口列表；`null` 表示扫描失败，`undefined` 表示需要自行扫描
   */
  public async autoConnectOnStartup(ports?: PortInfo[] | null): Promise<void> {
    if (!this._readAutoConnectSetting()) { return; }
    const availablePorts = ports === undefined ? await this._listAvailablePorts() : ports;
    if (!availablePorts) { return; }
    const available = new Set(availablePorts.map((port) => port.path));
    for (const info of this._host.list()) {
      const rt = this._host.runtime(info.id);
      if (!rt || rt.manager.isConnected) { continue; }
      const saved = rt.manager.config.port;
      if (!saved || !available.has(saved)) { continue; }
      const config: SerialConfig = { ...rt.manager.config, port: saved, logBufferKB: this._readLogBufferKB() };
      const result = await this._host.connect(info.id, config);
      if (!result.ok) {
        rt.manager.injectLog(`[WARN] Auto-connect to ${saved} failed: ${result.error ?? 'unknown error'}\n`);
      }
    }
  }

  /** 全量扫描串口（失败返回 null，调用方据此跳过校验/自动连接，避免误清或误报） */
  private async _listAvailablePorts(): Promise<PortInfo[] | null> {
    try {
      return await this._host.primary().manager.listPorts({ metadata: 'full', forceMetadata: true });
    } catch {
      return null;
    }
  }

  /** 创建编辑器区面板并绑定监视器（showOptions 决定分组与是否抢焦点） */
  private _createPanel(
    monitorId: string,
    showOptions: vscode.ViewColumn | { viewColumn: vscode.ViewColumn; preserveFocus?: boolean },
  ): void {
    const meta = this._host.registry.get(monitorId);
    if (!meta) { return; }
    const panel = vscode.window.createWebviewPanel(
      SerialPanelProvider.panelViewType,
      `${meta.index}=${meta.name}`,
      showOptions,
      {
        enableScripts: true,
        retainContextWhenHidden: true,
        localResourceRoots: [this._context.extensionUri],
      },
    );
    panel.iconPath = {
      light: vscode.Uri.joinPath(this._context.extensionUri, 'media', 'SerialAgentPlus.png'),
      dark: vscode.Uri.joinPath(this._context.extensionUri, 'media', 'SerialAgentPlus.png'),
    };
    this.resolveWebviewPanel(panel, monitorId);
  }

  /** 将指定监视器展示到编辑器区（按 monitorOpenTarget 设置选择分组），已打开则前置 */
  public openMonitorInEditor(monitorId: string): void {
    const meta = this._host.registry.get(monitorId);
    if (!meta) {
      vscode.window.showWarningMessage(`[Serial Agent Plus] ${this._t('notifyMonitorNotFound')}`);
      return;
    }
    for (const [panel, mid] of this._panels) {
      if (mid === monitorId) {
        panel.reveal();
        return;
      }
    }
    const target = vscode.workspace.getConfiguration('serialagent-plus')
      .get<'active' | 'beside'>('monitorOpenTarget', 'active');
    this._createPanel(
      monitorId,
      target === 'beside' ? vscode.ViewColumn.Beside : vscode.ViewColumn.Active,
    );
  }

  private _refreshPanelTitle(panel: vscode.WebviewPanel, monitorId: string): void {
    const meta = this._host.registry.get(monitorId);
    if (meta) {
      panel.title = `${meta.index}=${meta.name}`;
    }
  }

  public async refreshPortList(options?: { forceFull?: boolean; silent?: boolean; target?: vscode.Webview }): Promise<void> {
    const send = (message: Record<string, unknown>) => {
      if (options?.target) {
        void options.target.postMessage(message);
      } else {
        this.postMessage(message);
      }
    };
    try {
      if (options?.forceFull) {
        const ports = await this._host.primary().manager.listPorts({
          metadata: 'full',
          forceMetadata: true,
        });
        this._portAutoRefresh.syncFingerprints(ports);
        send({ type: 'updatePorts', ports });
        return;
      }

      const ports = await this._portAutoRefresh.refreshOnce();
      if (ports) {
        send({ type: 'updatePorts', ports });
      }
    } catch (err: unknown) {
      if (options?.silent) {
        return;
      }
      const msg = err instanceof Error ? err.message : String(err);
      vscode.window.showErrorMessage(`[Serial Agent Plus] ${this._t('notifyScanFailed', [msg])}`);
    }
  }

  public handlePortRefreshConfigChange(): void {
    this._portAutoRefresh.handleConfigChange();
  }

  /** 读取后台配置 serialagent-plus.logBufferKB（钳制 1..10240） */
  private _readLogBufferKB(): number {
    const kb = vscode.workspace.getConfiguration('serialagent-plus').get<number>('logBufferKB', 1024);
    return Math.max(1, Math.min(10240, Math.floor(kb) || 1024));
  }

  /** 读取日志区 DOM 渲染行数上限（0 = 与日志缓冲一致，不设渲染上限） */
  private _readLogRenderLines(): number {
    const lines = vscode.workspace.getConfiguration('serialagent-plus').get<number>('logRenderLines', 1000);
    const floor = Math.floor(lines);
    if (!Number.isFinite(floor) || floor < 0) { return 1000; }
    return Math.min(100000, floor);
  }

  /** 读取语言设置（auto | zh-cn | en） */
  private _readLanguageSetting(): 'auto' | 'zh-cn' | 'en' {
    const value = vscode.workspace.getConfiguration('serialagent-plus').get<string>('language', 'auto');
    return value === 'zh-cn' || value === 'en' ? value : 'auto';
  }

  /** 实际生效的面板语言：auto 依据 VS Code 显示语言（默认跟随系统语言环境）解析 */
  private _effectiveLanguage(): PanelLanguage {
    return resolveLanguage(this._readLanguageSetting(), vscode.env.language);
  }

  /** 扩展侧用户可见文案（通知/警告），随语言设置 */
  private _t(key: string, replacements?: Array<string | number>): string {
    let text = panelT(this._effectiveLanguage(), key);
    if (replacements) {
      replacements.forEach((value, i) => { text = text.replace(`{${i}}`, String(value)); });
    }
    return text;
  }

  /** UI 行为开关（默认关闭，保持用户当前布局不被自动改变） */
  private _readUiOptions(): { collapseConfigOnConnect: boolean; confirmDeleteMonitor: boolean } {
    const config = vscode.workspace.getConfiguration('serialagent-plus');
    return {
      collapseConfigOnConnect: config.get<boolean>('collapseConfigOnConnect', false),
      confirmDeleteMonitor: config.get<boolean>('confirmDeleteMonitor', false),
    };
  }

  /** 快捷指令维护模式（shared=共用（默认）/ per-monitor=按监视器） */
  private _quickCommandsScope(): 'shared' | 'per-monitor' {
    return vscode.workspace
      .getConfiguration('serialagent-plus')
      .get<'shared' | 'per-monitor'>('quickCommandsScope', 'shared');
  }

  /** 启动时是否自动连接保存的端口（默认关闭） */
  private _readAutoConnectSetting(): boolean {
    return vscode.workspace
      .getConfiguration('serialagent-plus')
      .get<boolean>('autoConnectOnStartup', false);
  }

  /** 设置变更：把 UI 开关同步到所有视口 */
  /**
   * 共用快捷指令跨窗口同步广播：窗口聚焦检测到他窗修改过 shared 键时，
   * 把最新列表推给本窗所有 webview（scope=shared 的 quickCommandsSync 消息，
   * webview 端直接更新共用列表并重渲染）。
   */
  public handleSharedQuickCommandsSync(): void {
    this.postMessage({
      type: 'quickCommandsSync',
      scope: 'shared',
      commands: this._host.getSharedQuickCommands(),
    });
  }

  public handleUiOptionsChange(): void {
    this.postMessage({ type: 'uiOptions', ...this._readUiOptions() });
  }

  /**
   * 快捷指令模式变更（quickCommandsScope）：桥接已有数据并广播到所有视口。
   * - →shared：全局键为空时，取第一个非空监视器的列表作为共用列表
   *   （老用户升级到默认 shared 模式时已有的按监视器指令无缝进入共用列表；幂等）
   * - →per-monitor：共用列表非空时，复制进所有空监视器（分别编辑的起点，
   *   已有各自列表的监视器不动）
   * 激活时也会调用（见 activate 的初始桥接，仅 shared 方向且幂等）
   */
  public handleQuickCommandsScopeChange(initial = false): void {
    const scope = this._quickCommandsScope();
    if (scope === 'shared') {
      if (this._host.getSharedQuickCommands().length === 0) {
        for (const info of this._host.list()) {
          const meta = this._host.registry.get(info.id);
          if (meta && meta.quickCommands.length > 0) {
            this._host.setSharedQuickCommands(meta.quickCommands);
            break;
          }
        }
      }
    } else if (!initial) {
      // 激活时的初始桥接不做 per-monitor 方向复制：per-monitor 模式下新建的
      // 监视器应从空列表开始（复制仅在用户显式切换模式的事件时执行一次）
      const shared = this._host.getSharedQuickCommands();
      if (shared.length > 0) {
        for (const info of this._host.list()) {
          const meta = this._host.registry.get(info.id);
          if (meta && meta.quickCommands.length === 0) {
            this._host.setQuickCommands(info.id, shared);
          }
        }
      }
    }
    this.postMessage({
      type: 'quickCommandsScopeChange',
      scope,
      sharedQuickCommands: scope === 'shared' ? this._host.getSharedQuickCommands() : undefined,
    });
  }

  /**
   * 语言设置变更：把生效语言推送到所有视口（高级面板即时切换）。
   * 设置页的标题与说明为中英双语并列（平台限制：VS Code 只在启动时按
   * 显示语言本地化设置页，无法随扩展设置动态切换），无需额外提示。
   */
  public handleLanguageChange(): void {
    this.postMessage({ type: 'language', language: this._effectiveLanguage() });
  }

  /** 配置变化：同步所有监视器与已打开的 webview（经 host 统一应用并广播） */
  public handleLogBufferConfigChange(): void {
    this._host.updateLogBufferKB(this._readLogBufferKB());
  }

  /** 与 webview 的 formatLogTimestamp 输出一致（含尾随空格），回放时原样追加 */
  private _logTimestamp(): string {
    const now = new Date();
    return `[${now.toTimeString().split(' ')[0]}.${String(now.getMilliseconds()).padStart(3, '0')}] `;
  }

  private _prefixTimestamp(monitorId: string, text: string): string {
    const showTimestamp = this._host.runtime(monitorId)?.manager.config.showTimestamp ?? false;
    return showTimestamp ? `${this._logTimestamp()}${text}` : text;
  }

  /** 新视口打开时回放的日志条（时间戳在产生的视口格式化后此处原样保存） */
  private _appendLogRing(monitorId: string, text: string, kind: 'text' | 'echo'): void {
    if (!monitorId) { return; }
    let ring = this._logRings.get(monitorId);
    if (!ring) {
      ring = { entries: [], bytes: 0 };
      this._logRings.set(monitorId, ring);
    }
    ring.entries.push({ text, kind });
    ring.bytes += Buffer.byteLength(text, 'utf8');
    this._trimLogRing(ring);
  }

  /** 按 serialagent-plus.logBufferKB 裁剪（与 webview 一致：至少保留最新一条） */
  private _trimLogRing(ring: LogRing): void {
    const limit = this._readLogBufferKB() * 1024;
    while (ring.entries.length > 1 && ring.bytes > limit) {
      const oldest = ring.entries.shift();
      if (!oldest) { break; }
      ring.bytes -= Buffer.byteLength(oldest.text, 'utf8');
    }
  }

  private _clearLogRing(monitorId: string): void {
    this._logRings.delete(monitorId);
  }

  /** 清空某监视器日志：缓冲 + 计数 + 终端实时行 + 回放环，并广播给所有视口 */
  public clearMonitorLog(monitorId: string): void {
    const rt = this._host.runtime(monitorId);
    if (rt) {
      rt.manager.clearLog();
      rt.manager.resetCounters();
      rt.session.resetEditing();
      // 无换行的 RX（如文本模式下收到的 HEX 数据）停留在实时行，必须一起清掉
      rt.session.clearLive();
      // HEX 显示模式下未提交的接收增量同样属于日志显示内容
      rt.hexLogPending = '';
    }
    this._clearLogRing(monitorId);
    this.postMessage({ type: 'clearLog', monitorId });
  }

  private _isAnyViewVisible(): boolean {
    if (this._view?.visible) { return true; }
    for (const [panel] of this._panels) {
      if (panel.visible) { return true; }
    }
    return false;
  }

  private _updatePortRefreshVisibility(): void {
    this._portAutoRefresh.onVisibilityChange(this._isAnyViewVisible());
  }

  public postMessage(message: Record<string, unknown>) {
    void this._view?.webview.postMessage(message);
    for (const [panel] of this._panels) {
      void panel.webview.postMessage(message);
    }
  }

  private _saveSerialProfiles(profiles: SerialProfile[]): void {
    void this._context.globalState.update('serialProfiles', profiles.slice(0, MAX_SERIAL_PROFILES));
  }

  private _loadSerialProfiles(): SerialProfile[] {
    return this._context.globalState.get<SerialProfile[]>('serialProfiles', []);
  }

  private _loadPanelUiState(): SerialPanelUiState {
    return this._normalizePanelUiState(this._context.globalState.get<Partial<SerialPanelUiState>>('serialPanelUiState', {}));
  }

  private _persistPanelUiState(partial: Partial<SerialPanelUiState>): void {
    const nextState = this._normalizePanelUiState({
      ...this._loadPanelUiState(),
      ...partial,
    });
    void this._context.globalState.update('serialPanelUiState', nextState);
  }

  private _normalizePanelUiState(state: Partial<SerialPanelUiState>): SerialPanelUiState {
    return {
      normalSendHeight: typeof state.normalSendHeight === 'number' ? state.normalSendHeight : undefined,
    };
  }

  /** 非法文件名字符（Windows/POSIX 交集）替换为 '-'，并压缩空白 */
  private _sanitizeFileNameSegment(value: string): string {
    const cleaned = value
      .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '-')
      .replace(/\s+/g, '-')
      .replace(/-{2,}/g, '-')
      .replace(/^[-.]+/, '')
      .slice(0, 40)
      .replace(/[-.]+$/, '');
    return cleaned || 'monitor';
  }

  /** 文件名时间戳：YYYYMMDDHHmmss */
  private _compactTimestamp(date: Date): string {
    const pad = (value: number) => String(value).padStart(2, '0');
    return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}`
      + `${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`;
  }

  /** 可读时间戳：YYYY-MM-DD HH:mm:ss */
  private _readableTimestamp(date: Date): string {
    const pad = (value: number) => String(value).padStart(2, '0');
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} `
      + `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
  }

  /** 默认文件名：serial-agent-plus-<监视器名>-<YYYYMMDDHHmmss>.log */
  private _defaultLogFileName(monitorId: string, now: Date): string {
    const meta = this._host.registry.get(monitorId);
    const segment = this._sanitizeFileNameSegment(meta?.name ?? 'monitor');
    return `serial-agent-plus-${segment}-${this._compactTimestamp(now)}.log`;
  }

  /** 文件头部的串口信息（与日志正文一起保存，便于事后回溯连接参数；标签随语言设置） */
  private _buildLogHeader(monitorId: string, lineCount: number, now: Date): string[] {
    const t = (key: string) => panelT(this._effectiveLanguage(), key);
    const meta = this._host.registry.get(monitorId);
    const rt = this._host.runtime(monitorId);
    const cfg = rt?.manager.config;
    const connected = !!rt?.manager.isConnected;
    const port = (connected ? rt!.manager.currentPath : cfg?.port) || '(none)';
    const baudRate = (connected ? rt!.manager.currentBaudRate : cfg?.baudRate) || 0;
    const frame = cfg ? `${cfg.dataBits}-${cfg.parity}-${cfg.stopBits}` : t('logHeaderFrameUnknown');

    const rows: Array<[string, string]> = [
      [t('logHeaderMonitor'), meta ? `${meta.index}=${meta.name}` : monitorId || '(unknown)'],
      [t('logHeaderConnection'), connected ? t('logHeaderConnected') : t('logHeaderDisconnected')],
      [t('logHeaderPort'), String(port)],
      [t('logHeaderBaudRate'), baudRate ? String(baudRate) : t('logHeaderBaudUnknown')],
      [t('logHeaderFrame'), frame],
      [t('logHeaderFlowControl'), cfg?.flowControl ?? 'none'],
      [t('logHeaderEncoding'), cfg?.encoding === 'gbk' ? 'GBK' : 'UTF-8'],
      [t('logHeaderRxTx'), `${formatByteCount(rt?.manager.rxBytes ?? 0)} / ${formatByteCount(rt?.manager.txBytes ?? 0)}`],
      [t('logHeaderExportedAt'), this._readableTimestamp(now)],
      [t('logHeaderLogLines'), String(lineCount)],
    ];
    const width = Math.max(...rows.map(([label]) => label.length));
    return [
      `# ${t('logHeaderTitle')}`,
      ...rows.map(([label, value]) => `# ${label.padEnd(width)} : ${value}`),
      `# ${t('logHeaderLogData')}`,
      '',
    ];
  }

  private async _saveLogToFile(monitorId: string, logLines: string[]): Promise<void> {
    const now = new Date();
    const fileName = this._defaultLogFileName(monitorId, now);
    const workspaceFolder = vscode.workspace.workspaceFolders?.[0];
    const defaultUri = workspaceFolder
      ? vscode.Uri.joinPath(workspaceFolder.uri, fileName)
      : vscode.Uri.file(path.join(os.homedir(), fileName));

    const target = await vscode.window.showSaveDialog({
      saveLabel: 'Save Serial Log',
      filters: {
        'Log Files': ['log', 'txt'],
        'All Files': ['*'],
      },
      defaultUri,
    });

    if (!target) {
      return;
    }

    const header = this._buildLogHeader(monitorId, logLines.length, now);
    const content = `${[...header, ...logLines].join('\n')}\n`;
    await vscode.workspace.fs.writeFile(target, Buffer.from(content, 'utf8'));
    vscode.window.showInformationMessage(`[Serial Agent Plus] ${this._t('logSaved', [target.fsPath])}`);
  }

  private _initializeView(webview: vscode.Webview, monitorId?: string): void {
    // 缓冲上限来自后台配置项 serialagent-plus.logBufferKB，应用到所有监视器
    this.handleLogBufferConfigChange();

    this._setupWebviewMessageHandler(webview, monitorId);
    // webview 脚本注册 message 监听前收到的 postMessage 会丢失（标签栏/快捷指令空白），
    // 因此初始状态等视口发来 ready 后再下发；这里先发一次覆盖"脚本已就绪"的竞态
    this._sendInitialState(webview, monitorId);
  }

  /** 向单个视口下发初始状态（restoreState + activateMonitor + 周期/连接/计数） */
  private _sendInitialState(webview: vscode.Webview, monitorId?: string): void {
    // 初始状态只发给"这个"新视口：广播会让其它视口误切标签（如 activateMonitor）
    const send = (message: Record<string, unknown>) => { void webview.postMessage(message); };

    send({ type: 'language', language: this._effectiveLanguage() });
    // 端口列表：走 refreshOnce（30 秒元数据缓存 + in-flight 去重）。
    // 不再用 forceFull：Windows 全量扫描要起 PowerShell（~1.4s），每次打开
    // 面板都强制冷扫是首次打开"卡顿感"的主要来源之一；可见性变化触发的
    // onVisibilityChange 已在需要时做全量扫描（去重锁保证合并）
    void this.refreshPortList({ silent: true, target: webview });

    // 监视器列表 + 各自配置与发送历史（webview 按 monitorId 分桶恢复）
    const monitors = this._host.list().map((info) => {
      const rt = this._host.runtime(info.id)!;
      return {
        ...info,
        config: rt.manager.config,
        sendHistory: rt.meta.sendHistory,
        triggers: rt.meta.triggers,
        sequences: rt.meta.sequences,
        quickCommands: rt.meta.quickCommands,
        ui: this._uiStates.get(info.id) ?? null,
      };
    });
    send({
      type: 'restoreState',
      monitors,
      serialProfiles: this._loadSerialProfiles(),
      quickCommandsScope: this._quickCommandsScope(),
      sharedQuickCommands: this._host.getSharedQuickCommands(),
      uiState: this._loadPanelUiState(),
      options: this._readUiOptions(),
    });
    // 全局日志缓冲上限直发本视口：webview 不再从各监视器配置里读该字段
    // （它是全局设置；激活时的广播可能早于脚本就绪而丢失，ready 后会重发）
    send({ type: 'updateLogBuffer', logBufferKB: this._readLogBufferKB(), logRenderLines: this._readLogRenderLines() });

    // 编辑器面板绑定指定监视器：恢复完成后切换激活标签
    if (monitorId) {
      send({ type: 'activateMonitor', monitorId });
    }

    // 补充推送各监视器的周期发送状态；已连接的再补连接状态与计数（webview 恢复时默认 disconnected）
    for (const rt of this._host.list().map((info) => this._host.runtime(info.id)!)) {
      // 周期发送状态：新视口打开时与已有视口一致（勾选 + 周期数值）
      send({
        type: 'periodicState',
        monitorId: rt.meta.id,
        ...this._host.periodicState(rt.meta.id),
      });
      if (rt.manager.isConnected) {
        send({
          type: 'updateStatus',
          monitorId: rt.meta.id,
          connected: true,
          port: rt.manager.currentPath,
          baudRate: rt.manager.currentBaudRate,
          parity: rt.manager.config.parity,
        });
        send({
          type: 'updateCounters',
          monitorId: rt.meta.id,
          rx: rt.manager.rxBytes,
          tx: rt.manager.txBytes,
        });
      }
    }
  }

  /** webview 消息监听器（按 webview 持有；dispose 时统一撤销，防 webview 重载后失联） */
  private _webviewDisposables = new Map<vscode.Webview, vscode.Disposable>();

  private _setupWebviewMessageHandler(webview: vscode.Webview, boundMonitorId?: string): void {
    // 每个物理 webview 只注册一次消息监听：webview HTML 重设/iframe 重载后
    // VS Code 会重建 postMessage 通道，但旧监听器的注册可能随 Disposable 被
    // GC 而丢失（返回值未持有时偶发失效），且重复 resolve 会造成双注册
    // （一条消息处理两次：addMonitor 建两个监视器等）。持有 Disposable 并幂等注册
    const existing = this._webviewDisposables.get(webview);
    if (existing) { return; }
    const disposable = webview.onDidReceiveMessage(async (data) => {
      const monitorId = typeof data.monitorId === 'string' ? data.monitorId : '';
      switch (data.type) {
        case 'ready': {
          // 视口脚本已注册消息监听：补发初始状态（首次下发可能早于脚本就绪而丢失）
          this._sendInitialState(webview, boundMonitorId);
          break;
        }

        case 'webviewError': {
          // webview 未捕获异常上报：直接写 Bridge 输出频道（面板故障可诊断）
          const msg = typeof data.message === 'string' ? data.message : String(data.message);
          const stack = typeof data.stack === 'string' ? data.stack : '';
          this._outputChannel?.appendLine(`[Serial Agent Plus] webview error: ${msg}`);
          if (stack) { this._outputChannel?.appendLine(stack.split('\n').slice(0, 6).join('\n')); }
          break;
        }

        case 'refreshPorts': {
          await this.refreshPortList({ forceFull: true });
          break;
        }

        case 'addMonitor': {
          if (this._host.registry.canCreate()) {
            this._host.createMonitor();
          } else {
            vscode.window.showWarningMessage(`[Serial Agent Plus] ${this._t('notifyMonitorLimit')}`);
          }
          break;
        }

        case 'deleteMonitor': {
          // 确认（confirmDeleteMonitor 开启时）已在 webview 侧弹出完成，这里直接删除
          if (!this._host.registry.canDelete()) {
            // 最后一个监视器不可删除：警告通知（而不是塞进串口状态栏）
            vscode.window.showWarningMessage(`[Serial Agent Plus] ${this._t('notifyOneMonitor')}`);
            break;
          }
          try {
            this._host.deleteMonitor(monitorId);
          } catch (err) {
            vscode.window.showWarningMessage(`[Serial Agent Plus] ${err instanceof Error ? err.message : String(err)}`);
          }
          break;
        }

        case 'renameMonitor': {
          try {
            const info = this._host.renameMonitor(monitorId, String(data.name ?? ''));
            this.postMessage({ type: 'renameResult', monitorId, ok: true, index: info.index, name: info.name });
          } catch (err) {
            this.postMessage({
              type: 'renameResult',
              monitorId,
              ok: false,
              error: err instanceof Error ? err.message : String(err),
            });
          }
          break;
        }

        case 'connect': {
          const rt = this._host.runtime(monitorId);
          if (!rt) { break; }
          const { port, baudRate, dataBits, parity, stopBits, flowControl } = data;
          if (!port) {
            vscode.window.showWarningMessage(`[Serial Agent Plus] ${this._t('notifySelectPort')}`);
            return;
          }
          const currentCfg = rt.manager.config;
          const normalizedFlowControl = this._normalizeFlowControl(flowControl ?? currentCfg.flowControl);
          const config: SerialConfig = {
            port,
            baudRate: baudRate ?? 115200,
            dataBits: dataBits ?? 8,
            parity: parity ?? 'none',
            stopBits: stopBits ?? 1,
            flowControl: normalizedFlowControl,
            lineEnding: currentCfg.lineEnding,
            showTimestamp: currentCfg.showTimestamp,
            hexMode: currentCfg.hexMode,
            encoding: currentCfg.encoding,
            rxIdleWrapMs: typeof data.rxIdleWrapMs === 'number' && data.rxIdleWrapMs >= 1
              ? Math.floor(data.rxIdleWrapMs)
              : currentCfg.rxIdleWrapMs,
            logBufferKB: this._readLogBufferKB(),
          };
          await this._host.connect(monitorId, config);
          break;
        }

        case 'disconnect': {
          const rt = this._host.runtime(monitorId);
          if (rt) { await rt.manager.disconnect(); }
          break;
        }

        case 'clearLog': {
          this.clearMonitorLog(monitorId);
          break;
        }

        case 'terminalKey': {
          const rt = this._host.runtime(monitorId);
          if (rt) { rt.session.handleKey(data.intent); }
          break;
        }

        case 'pasteToTerminal': {
          // Ctrl/Cmd+V：由扩展侧读取剪贴板（webview 无剪贴板读权限），写入终端输入行
          const rt = this._host.runtime(monitorId);
          if (!rt) { break; }
          const text = await vscode.env.clipboard.readText();
          if (text) { rt.session.handleKey({ type: 'paste', text }); }
          break;
        }

        case 'requestMonitorSnapshot': {
          // 新视口 / 切换标签：回放该监视器的日志与终端快照，两个视口数据保持一致
          if (!monitorId) { break; }
          const rt = this._host.runtime(monitorId);
          const ring = this._logRings.get(monitorId);
          void webview.postMessage({
            type: 'monitorSnapshot',
            monitorId,
            entries: ring ? ring.entries.map((entry) => ({ ...entry })) : [],
            terminal: rt ? rt.session.snapshot() : null,
          });
          break;
        }

        case 'setPeriodicSend': {
          // 周期发送：宿主侧单一定时器（视口只发指令，避免双视口双发）
          this._host.setPeriodicSend(monitorId, {
            enabled: !!data.enabled,
            intervalMs: Number(data.intervalMs) || 1000,
            text: typeof data.text === 'string' ? data.text : undefined,
            payload: typeof data.payload === 'string' ? data.payload : undefined,
            hexSend: data.hexSend === undefined ? undefined : !!data.hexSend,
            echo: data.echo === undefined ? undefined : !!data.echo,
          });
          break;
        }

        case 'openMonitorInEditor': {
          // 标题行"展开到编辑器区"按钮：展开当前选定的监视器
          if (monitorId) {
            this.openMonitorInEditor(monitorId);
          }
          break;
        }

        case 'sendData': {
          const rt = this._host.runtime(monitorId);
          if (!rt) { break; }
          const cfg = rt.manager.config;
          const hexSend = data.hexSend ?? false;
          const lineEnding = typeof data.lineEnding === 'string'
            ? data.lineEnding
            : cfg.lineEnding;
          await rt.manager.send(data.text, hexSend, lineEnding);
          break;
        }

        case 'updateSettings': {
          const rt = this._host.runtime(monitorId);
          if (!rt) { break; }
          const partial: Partial<SerialConfig> = {};
          if (data.showTimestamp !== undefined) { partial.showTimestamp = data.showTimestamp; }
          if (data.hexMode !== undefined) { partial.hexMode = data.hexMode; }
          if (data.lineEnding !== undefined) { partial.lineEnding = data.lineEnding; }
          if (data.encoding !== undefined) { partial.encoding = data.encoding === 'gbk' ? 'gbk' : 'utf8'; }
          if (data.rxIdleWrapMs !== undefined) {
            partial.rxIdleWrapMs = Math.max(1, Math.min(60000, Math.floor(Number(data.rxIdleWrapMs) || 20)));
          }
          if (data.flowControl !== undefined) { partial.flowControl = this._normalizeFlowControl(data.flowControl); }
          rt.manager.updateSettings(partial);
          this._host.registry.updateConfig(monitorId, partial);
          // 广播到所有视口（侧边栏 + 编辑器面板）：同一监视器的显示选项保持一致
          this.postMessage({ type: 'settingsSync', monitorId, settings: partial });
          break;
        }

        case 'saveSendHistory': {
          this._host.registry.updateSendHistory(monitorId, data.history ?? []);
          // 广播：另一视口的发送历史下拉同步更新
          this.postMessage({ type: 'sendHistorySync', monitorId, history: data.history ?? [] });
          break;
        }

        case 'saveSerialProfiles': {
          this._saveSerialProfiles(data.profiles ?? []);
          break;
        }

        case 'uiStateChange': {
          // 任一视口的完整 UI 状态变化：记录并广播到所有视口（同一监视器保持一致）
          if (monitorId && data.state && typeof data.state === 'object') {
            this._uiStates.set(monitorId, data.state as Record<string, unknown>);
            this.postMessage({ type: 'uiStateSync', monitorId, state: data.state });
          }
          break;
        }

        case 'saveQuickCommands': {
          if (!Array.isArray(data.commands)) { break; }
          if (this._quickCommandsScope() === 'shared') {
            // shared 模式：所有监视器共用一份（全局键），编辑立即对全部监视器生效
            const saved = this._host.setSharedQuickCommands(data.commands);
            this.postMessage({ type: 'quickCommandsSync', scope: 'shared', commands: saved });
          } else {
            // per-monitor 模式：按监视器持久化（注册表），广播到所有视口
            if (!monitorId) { break; }
            const saved = this._host.setQuickCommands(monitorId, data.commands);
            this.postMessage({ type: 'quickCommandsSync', monitorId, commands: saved });
          }
          break;
        }

        case 'saveTriggers': {
          // 触发发送规则：注册表持久化（host 侧规整字段）后广播到所有视口
          if (!monitorId || !Array.isArray(data.triggers)) { break; }
          const saved = this._host.setTriggers(monitorId, data.triggers);
          this.postMessage({ type: 'triggerSync', monitorId, triggers: saved });
          break;
        }

        case 'saveSequences': {
          // 顺序发送行：注册表持久化（host 侧规整字段）后广播到所有视口；
          // 结构变化（顺序号/HEX/数据增删改）时 host 已停止运行中的序列
          if (!monitorId || !Array.isArray(data.sequences)) { break; }
          const saved = this._host.setSequences(monitorId, data.sequences);
          this.postMessage({ type: 'sequenceSync', monitorId, sequences: saved.rows });
          break;
        }

        case 'sendSequenceRow': {
          // 单击行发送：立即发送该行数据（SEQ>> 回显）
          if (!monitorId) { break; }
          this._host.sendSequenceRow(monitorId, String(data.data ?? ''), data.hex === true);
          break;
        }

        case 'runSequence': {
          // 启停顺序发送：host 侧逐行发送并广播运行状态（loop = 循环模式）
          if (!monitorId) { break; }
          this._host.runSequence(monitorId, data.run === true, data.loop === true);
          break;
        }

        case 'saveConfig': {
          if (data.config && monitorId) {
            const rt = this._host.runtime(monitorId);
            if (rt) {
              // 同时写入 manager（运行时配置）与 registry（持久化）：两者不一致时，
              // 新视口恢复、启动校验（设备是否还在）会读到旧的端口
              this._host.updateMonitorConfig(monitorId, { ...rt.manager.config, ...data.config });
            }
          }
          break;
        }

        case 'saveLogToFile': {
          // monitorId 决定默认文件名与文件头部的串口信息；缺失时回退到主监视器
          const targetId = monitorId || this._host.list()[0]?.id || '';
          await this._saveLogToFile(targetId, data.lines ?? []);
          break;
        }

        case 'savePanelLayout': {
          if (typeof data.normalSendHeight === 'number') {
            this._persistPanelUiState({ normalSendHeight: data.normalSendHeight });
          }
          break;
        }
      }
    });
    this._webviewDisposables.set(webview, disposable);
  }

  private _normalizeFlowControl(value: unknown): SerialConfig['flowControl'] {
    switch (value) {
      case 'rtscts':
      case 'xon':
      case 'xoff':
      case 'none':
        return value;
      default:
        return 'none';
    }
  }

  private _getHtmlForWebview(webview: vscode.Webview, panelMode = false): string {
    const scriptUri = webview.asWebviewUri(vscode.Uri.joinPath(this._context.extensionUri, 'media', 'main.js'));
    const hexFormatUri = webview.asWebviewUri(vscode.Uri.joinPath(this._context.extensionUri, 'media', 'hex-format.js'));
    const i18nUri = webview.asWebviewUri(vscode.Uri.joinPath(this._context.extensionUri, 'media', 'i18n.js'));
    const styleResetUri = webview.asWebviewUri(vscode.Uri.joinPath(this._context.extensionUri, 'media', 'reset.css'));
    const styleVSCodeUri = webview.asWebviewUri(vscode.Uri.joinPath(this._context.extensionUri, 'media', 'vscode.css'));
    const styleMainUri = webview.asWebviewUri(vscode.Uri.joinPath(this._context.extensionUri, 'media', 'main.css'));
    const styleCodiconsUri = webview.asWebviewUri(
      vscode.Uri.joinPath(
        this._context.extensionUri,
        'node_modules', '@vscode', 'codicons', 'dist', 'codicon.css',
      ),
    );
    // 高级显示面板静态文案按生效语言生成（动态触发行文案由 webview 按 i18n.js 渲染）
    const lang = this._effectiveLanguage();
    const T = (key: string) => panelT(lang, key);

    const nonce = getNonce();
    const baudratePresetOptions = [
      `<option value="" data-i18n="custom">${T('custom')}</option>`,
      ...DEFAULT_BAUDRATES.map((baudrate) => `<option value="${baudrate}"${baudrate === 115200 ? ' selected' : ''}>${baudrate}</option>`),
    ].join('');

    return `<!DOCTYPE html>
<html lang="${lang === 'zh-cn' ? 'zh-cn' : 'en'}">
<head>
  <meta charset="UTF-8">
  <meta http-equiv="Content-Security-Policy"
    content="default-src 'none'; style-src ${webview.cspSource}; font-src ${webview.cspSource}; script-src 'nonce-${nonce}';">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <link href="${styleResetUri}" rel="stylesheet">
  <link href="${styleVSCodeUri}" rel="stylesheet">
  <link href="${styleMainUri}" rel="stylesheet">
  <link href="${styleCodiconsUri}" rel="stylesheet">
  <title>Serial Agent Plus Monitor</title>
</head>
<body${panelMode ? ' class="panel-view"' : ''}>
  <div class="accordion-root">
  <section id="panel-monitor" class="accordion-panel accordion-panel--monitor is-expanded" data-panel="monitor">
    <div id="accordion-body-monitor" class="accordion-body">
    <div class="monitor-panel-main">
    <div class="monitor-tabs-wrap">
      <div id="monitor-tabs-slider" class="monitor-tabs-slider" aria-hidden="true"><div class="monitor-tabs-slider-thumb"></div></div>
    <div class="monitor-tabs-scroll">
      <div id="monitor-tabs" class="monitor-tabs" aria-label="Serial monitors"></div>
      <button id="btn-add-monitor" class="monitor-tabs-add" type="button" title="${T('addMonitorTip')}" data-i18n-title="addMonitorTip">&#43;</button>
    </div>
    </div>
    <div class="monitor-title-row">
    <span id="monitor-name-title" class="monitor-title-row-name" title="${T('renameTip').replace('{0}', '1=Serial Monitor1')}">1=Serial Monitor1</span>
    <span class="spacer"></span>
    <button id="btn-monitor-expand" class="monitor-row-btn" type="button" title="${T('expandTip')}" data-i18n-title="expandTip">
      <span class="codicon codicon-link-external" aria-hidden="true"></span>
    </button>
    </div>
    <div class="monitor-status-bar">
      <span id="status-dot" class="status-indicator status-disconnected"></span>
      <span id="status-text" class="hidden"></span>
      <span id="monitor-port-chip" class="config-chip hidden"></span>
      <span id="monitor-baud-chip" class="config-chip hidden"></span>
      <span id="monitor-parity-chip" class="config-chip hidden"></span>
      <span class="spacer"></span>
      <span id="rx-count" class="counter" title="${T('rxTip')}" data-i18n-title="rxTip">RX: 0</span>
      <span id="tx-count" class="counter" title="${T('txTip')}" data-i18n-title="txTip">TX: 0</span>
      <button id="btn-config-toggle" class="status-action-btn" type="button" title="${T('configTip')}" data-i18n-title="configTip" aria-expanded="false">
        <span class="config-toggle-icon" aria-hidden="true"></span><span data-i18n="btnConfig">${T('btnConfig')}</span>
      </button>
      <button id="btn-monitor-connect" class="status-action-btn status-action-primary" type="button" title="${T('connectTip')}" data-i18n-title="connectTip">${T('connectOpen')}</button>
    </div>

    <div id="serial-config-drawer" class="serial-config-drawer hidden">
    <div id="serial-config-section" class="panel-inner">
    <div class="config-section">
    <div class="config-row">
      <label data-i18n="cfgPort">${T('cfgPort')}</label>
      <div class="config-control">
        <select id="port-select"><option value="" data-i18n="refreshOption">${T('refreshOption')}</option></select>
        <button id="btn-refresh" class="icon-btn" title="${T('refreshTip')}" data-i18n-title="refreshTip">&#x21bb;</button>
      </div>
    </div>
    <div class="config-row">
      <label data-i18n="cfgBaud">${T('cfgBaud')}</label>
      <div class="config-control">
        <select id="baudrate-preset-select" title="${T('baudPresetTip')}" data-i18n-title="baudPresetTip">${baudratePresetOptions}</select>
        <input id="baudrate-input" type="number" value="115200" min="1" title="${T('baudTip')}" data-i18n-title="baudTip" />
      </div>
    </div>
    <div class="config-row">
      <label data-i18n="cfgParity">${T('cfgParity')}</label>
      <div class="config-control">
        <select id="parity-select">
          <option value="none" selected>None</option><option value="even">Even</option>
          <option value="odd">Odd</option><option value="mark">Mark</option>
          <option value="space">Space</option>
        </select>
      </div>
    </div>
    <div id="advanced-config" class="config-section">
      <div class="config-row">
        <label data-i18n="cfgData">${T('cfgData')}</label>
        <select id="databits-select">
          <option value="5">5</option><option value="6">6</option>
          <option value="7">7</option><option value="8" selected>8</option>
        </select>
      </div>
      <div class="config-row">
        <label data-i18n="cfgStop">${T('cfgStop')}</label>
        <select id="stopbits-select">
          <option value="1" selected>1</option><option value="1.5">1.5</option>
          <option value="2">2</option>
        </select>
      </div>
      <div class="config-row">
        <label data-i18n="cfgFlow">${T('cfgFlow')}</label>
        <select id="flow-control-select" title="${T('flowTip')}" data-i18n-title="flowTip">
          <option value="none" selected>None</option>
          <option value="rtscts">RTS/CTS</option>
          <option value="xon">XON/XOFF</option>
          <option value="xoff">XOFF only</option>
        </select>
      </div>
    </div>
    </div>

    </div>

    </div>

    <div class="log-toolbar">
      <input id="log-search" class="log-search-input" type="text" placeholder="${T('searchPh')}" data-i18n-ph="searchPh" />
      <button id="btn-freeze" class="btn-secondary btn-compact" type="button" data-i18n="freeze">${T('freeze')}</button>
      <button id="btn-copy-log" class="btn-secondary btn-compact" type="button" data-i18n="copy">${T('copy')}</button>
      <button id="btn-save-log" class="btn-secondary btn-compact" type="button" data-i18n="save">${T('save')}</button>
      <button id="btn-clear" class="btn-secondary btn-icon-compact" type="button" title="${T('clearTip')}" data-i18n-title="clearTip" aria-label="${T('clearTip')}" data-i18n-aria="clearTip">
        <svg class="btn-icon-svg clear-broom" viewBox="0 0 16 16" aria-hidden="true" focusable="false" fill="currentColor">
          <path d="M14.854 1.146a.5.5 0 0 0-.707 0L9.476 5.817A3.5 3.5 0 0 0 4.653 6.19l-.684.639-2.675 1.216a.5.5 0 0 0-.285.809l6 6a.5.5 0 0 0 .443.138.5.5 0 0 0 .366-.245l1.212-2.667.686-.686A3.5 3.5 0 0 0 10.184 6.524l4.67-4.67a.5.5 0 0 0 0-.707ZM4.141 7.849l4.01 4.01-.808 1.777L2.364 8.657 4.141 7.849Zm4.609 3.194L4.969 7.263l.372-.347.012-.012A2.5 2.5 0 0 1 9.146 6.854a2.5 2.5 0 0 1-1.793 4.189h-.003Z"/>
        </svg>
      </button>
    </div>

    <div class="options-bar">
      <label class="option-item" title="${T('optTimeTip')}" data-i18n-title="optTimeTip">
        <input type="checkbox" id="opt-timestamp" checked />
        <span data-i18n="optTime">${T('optTime')}</span>
      </label>
      <label class="option-item" title="${T('optHexRecvTip')}" data-i18n-title="optHexRecvTip">
        <input type="checkbox" id="opt-hex" />
        <span data-i18n="optHexRecv">${T('optHexRecv')}</span>
      </label>
      <label class="option-item send-ending-option" title="${T('optWrapTip')}" data-i18n-title="optWrapTip">
        <span data-i18n="optWrap">${T('optWrap')}</span>
        <input id="rx-idle-wrap-input" class="periodic-interval-input" type="number" min="1" step="1" value="20" />
        <span>ms</span>
      </label>
      <label class="option-item" title="${T('optEchoTip')}" data-i18n-title="optEchoTip">
        <input type="checkbox" id="opt-echo" checked />
        <span data-i18n="optEcho">${T('optEcho')}</span>
      </label>
      <label class="option-item" title="${T('optAutoScrollTip')}" data-i18n-title="optAutoScrollTip">
        <input type="checkbox" id="opt-auto-scroll" checked />
        <span data-i18n="optAutoScroll">${T('optAutoScroll')}</span>
      </label>
      <button id="btn-advanced-display" class="option-item btn-advanced-display" type="button" title="${T('advancedTitleTip')}" data-i18n-title="advancedTitleTip" aria-expanded="false">
        <span class="codicon codicon-chevron-down advanced-chevron" aria-hidden="true"></span>
        <span class="advanced-btn-text" data-i18n="advancedTitle">${T('advancedTitle')}</span>
      </button>
    </div>

    <div id="display-advanced-panel" class="display-advanced-panel hidden">
      <div class="advanced-section">
        <div id="advanced-encoding-title" class="advanced-section-title" data-i18n="encodingSection">${T('encodingSection')}</div>
        <label id="advanced-encoding-label" class="option-item send-ending-option" title="${T('encodingTip')}" data-i18n-title="encodingTip">
          <span id="advanced-encoding-text" data-i18n="encodingSection">${T('encodingSection')}</span>
          <select id="encoding-select">
            <option value="utf8" selected>UTF-8</option>
            <option value="gbk">GBK</option>
          </select>
        </label>
      </div>
      <div class="advanced-section">
        <div class="advanced-section-title">
          <span id="trigger-section-title" data-i18n="triggerSection">${T('triggerSection')}</span>
          <span id="trigger-info" class="codicon codicon-info advanced-info" title="${T('triggerHint')}" data-i18n-title="triggerHint"></span>
          <span class="spacer"></span>
          <button id="btn-trigger-add" class="btn-secondary btn-compact advanced-title-btn" type="button" title="${T('triggerAddTip')}" data-i18n-title="triggerAddTip" data-i18n="triggerAdd">${T('triggerAdd')}</button>
          <button id="btn-trigger-clear" class="btn-secondary btn-compact advanced-title-btn" type="button" title="${T('triggerClearTip')}" data-i18n-title="triggerClearTip" data-i18n="triggerClear">${T('triggerClear')}</button>
        </div>
        <div id="trigger-list" class="trigger-list"></div>
      </div>
      <div class="advanced-section">
        <div class="advanced-section-title">
          <span id="sequence-section-title" data-i18n="sequenceSection">${T('sequenceSection')}</span>
          <span id="sequence-info" class="codicon codicon-info advanced-info" title="${T('sequenceHint')}" data-i18n-title="sequenceHint"></span>
          <span class="spacer"></span>
          <label id="seq-cycle-label" class="option-item trigger-flag" title="${T('seqCycleTip')}" data-i18n-title="seqCycleTip">
            <input type="checkbox" id="seq-cycle" />
            <span data-i18n="seqCycle">${T('seqCycle')}</span>
          </label>
          <button id="btn-sequence-run" class="btn-secondary btn-compact advanced-title-btn" type="button">${T('sequenceRun')}</button>
          <button id="btn-sequence-add" class="btn-secondary btn-compact advanced-title-btn" type="button" title="${T('seqAddTip')}" data-i18n-title="seqAddTip" data-i18n="seqAdd">${T('seqAdd')}</button>
          <button id="btn-sequence-clear" class="btn-secondary btn-compact advanced-title-btn" type="button" title="${T('seqClearTip')}" data-i18n-title="seqClearTip" data-i18n="seqClear">${T('seqClear')}</button>
        </div>
        <div id="sequence-list" class="trigger-list"></div>
      </div>
    </div>

  <div class="content-wrapper">
    <div class="log-section">
      <div id="log-empty-state" class="empty-state" data-i18n="emptyState">${T('emptyState')}</div>
      <div id="log-area" class="log-area" tabindex="-1"></div>
    </div>
    <div id="resize-handle" class="resize-handle" title="${T('resizeTip')}" data-i18n-title="resizeTip"></div>
    <div class="send-section" id="send-section">
      <div class="quick-command-bar">
        <div id="quick-command-list" class="quick-command-list"></div>
      </div>

      <details id="quick-command-editor" class="quick-command-editor">
        <summary data-i18n="qcManage">${T('qcManage')}</summary>
        <div class="quick-command-form">
          <input id="quick-command-label" class="quick-command-input" type="text" placeholder="${T('qcLabelPh')}" data-i18n-ph="qcLabelPh" />
          <textarea id="quick-command-value" class="quick-command-input quick-command-value" rows="3" placeholder="${T('qcValuePh')}" data-i18n-ph="qcValuePh"></textarea>
          <label class="option-item option-item-inline" title="${T('qcHexTip')}" data-i18n-title="qcHexTip">
            <input type="checkbox" id="quick-command-hex" />
            <span data-i18n="qcHex">${T('qcHex')}</span>
          </label>
          <button id="btn-quick-command-save" class="btn-secondary btn-compact" type="button" data-i18n="qcSave">${T('qcSave')}</button>
          <button id="btn-quick-command-reset" class="btn-secondary btn-compact" type="button" data-i18n="qcReset">${T('qcReset')}</button>
        </div>
        <div id="quick-command-manage-list" class="quick-command-manage-list"></div>
      </details>

      <div class="send-options-row">
        <label class="option-item" title="${T('hexSendTip')}" data-i18n-title="hexSendTip">
          <input type="checkbox" id="opt-hex-send" />
          <span data-i18n="qcHex">${T('qcHex')}</span>
        </label>
        <label class="option-item send-ending-option" title="${T('endTip')}" data-i18n-title="endTip">
          <span data-i18n="endLabel">${T('endLabel')}</span>
          <select id="line-ending-select">
            <option value="none" selected>None</option>
            <option value="lf">LF</option>
            <option value="crlf">CRLF</option>
            <option value="cr">CR</option>
          </select>
        </label>
        <div class="history-dropdown" id="history-dropdown">
          <button class="history-toggle" id="history-toggle" type="button" data-i18n="historyToggle">${T('historyToggle')}</button>
          <div class="history-menu" id="history-menu"></div>
        </div>
        <div class="cycle-group" title="${T('cycleTip')}" data-i18n-title="cycleTip">
          <label class="option-item">
            <input type="checkbox" id="opt-periodic-send" />
            <span data-i18n="cycle">${T('cycle')}</span>
          </label>
          <input id="periodic-interval-input" class="periodic-interval-input" type="number" min="10" step="10" value="1000" title="${T('cycleIntervalTip')}" data-i18n-title="cycleIntervalTip" />
          <span class="periodic-unit">ms</span>
        </div>
        <button id="btn-send" class="btn-send" data-i18n="send">${T('send')}</button>
      </div>
      <div class="send-input-row">
        <textarea id="send-input" rows="3" placeholder="${T('sendPh')}" data-i18n-ph="sendPh"></textarea>
      </div>
    </div>
    </div>
    </div>
  </section>
  </div>

  <script nonce="${nonce}">
    // 全局错误上报：任何未捕获异常（含初始化期）立刻发回扩展宿主写进 Bridge
    // 输出频道（面板空白/功能失效时可直接看到根因，而不是静默白屏）。
    // 注意：不能在错误时刻调 acquireVsCodeApi（二次调用会抛错，且 main.js 可能
    // 已获取过实例）——优先用 main.js 发布的 window.__serialAgentVscodeApi；
    // 仅当 main.js 尚未执行（加载失败等）时才自己获取一次
    window.addEventListener('error', (e) => {
      try {
        var api = window.__serialAgentVscodeApi;
        if (!api) {
          try { api = acquireVsCodeApi(); } catch (_) { return; }
        }
        api.postMessage({
          type: 'webviewError', message: String(e.message),
          stack: String(e.error && e.error.stack || '').slice(0, 2000),
        });
      } catch (_) { /* 上报失败不二次抛错 */ }
    });
    window.addEventListener('unhandledrejection', (e) => {
      try {
        var api = window.__serialAgentVscodeApi;
        if (!api) {
          try { api = acquireVsCodeApi(); } catch (_) { return; }
        }
        api.postMessage({
          type: 'webviewError', message: 'unhandledrejection: ' + String(e.reason), stack: '',
        });
      } catch (_) { /* 上报失败不二次抛错 */ }
    });
  </script>
  <script nonce="${nonce}" src="${hexFormatUri}"></script>
  <script nonce="${nonce}" src="${i18nUri}"></script>
  <script nonce="${nonce}" src="${scriptUri}"></script>
</body>
</html>`;
  }
}

function getNonce(): string {
  return crypto.randomBytes(16).toString('hex');
}

/** 字节数可读化（与 webview 的日志计数显示一致） */
function formatByteCount(bytes: number): string {
  if (bytes < 1024) { return `${bytes} B`; }
  if (bytes < 1048576) { return `${(bytes / 1024).toFixed(1)} KB`; }
  return `${(bytes / 1048576).toFixed(1)} MB`;
}
