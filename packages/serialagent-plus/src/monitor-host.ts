import * as vscode from 'vscode';
import { SerialManager } from './serial-manager';
import { MonitorRegistry, MonitorMeta, MonitorStorage, TriggerRule, SequenceRow, QuickCommand } from './monitor-registry';
import { TerminalSession } from './terminal-session';
import { SerialConfig, SerialEncoding } from './types';
import { decodeSerialText, encodeSerialText } from './text-codec';

// 与 webview 共用的 HEX 回显格式化（纯函数 UMD 模块）
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { normalizeHexInput } = require('../media/hex-format.js') as {
  normalizeHexInput: (text: string) => string;
};

/** 每监视器运行时：元数据 + 串口管理器 + 终端会话 + 未连接时的待发终端字节 */
export interface MonitorRuntime {
  meta: MonitorMeta;
  manager: SerialManager;
  session: TerminalSession;
  pendingTerminalBytes: string | null;
  /** HEX 显示模式：已下发但尚未被空闲换行提交的接收增量分片（不进终端实时行；提交时一次 join） */
  hexLogPendingChunks: string[];
  /** 当前待提交增量拼成的文本（只读视图；写入时整体替换分片） */
  hexLogPending: string;
  /** 触发发送规则（与注册表 meta.triggers 同步的运行时副本） */
  triggers: TriggerRule[];
  /** 顺序发送行（与注册表 meta.sequences 同步的运行时副本） */
  sequences: SequenceRow[];
  /** 每条规则待发的延时回复定时器（按规则下标索引，新触发重置旧定时） */
  triggerTimers: Map<number, ReturnType<typeof setTimeout>>;
  /** 顺序发送运行状态（null = 未运行；timer 为当前行延时定时器） */
  sequence: { timer: ReturnType<typeof setTimeout> | null; index: number; loop: boolean; rows: SequenceRow[] } | null;
  /** 最近一次设置的周期（定时器停止后仍保留，供新视口同步显示） */
  periodicIntervalMs: number;
  /** 周期发送状态：定时器在宿主侧运行，视口只发指令/收状态，天然不会双发 */
  periodic: {
    timer: ReturnType<typeof setInterval> | null;
    intervalMs: number;
    /** 发送框原文（回显/历史与手动发送一致） */
    text: string;
    /** 实际落串口的内容（文本模式已解释 \r\n\t\xNN 转义） */
    payload: string;
    hexSend: boolean;
    echo: boolean;
  } | null;
}

/** 面向 UI 的监视器摘要（含连接状态） */
export interface MonitorViewInfo {
  id: string;
  index: number;
  name: string;
  connected: boolean;
  port: string;
  baudRate: number;
  parity: string;
}

/** 剥离 OSC（窗口标题等）序列；CSI 保留给终端会话按语义解释 */
function stripOsc(text: string): string {
  return text.replace(/\u001b\][^\u0007]*(\u0007|\u001b\\)/g, '');
}

/**
 * 解释发送文本的转义序列（文本模式）：\r \n \t \0 \xNN \\；
 * 与 webview 手动发送的 unescapeSendText 逻辑一致（触发/顺序发送共用）。
 */
function unescapeSendText(text: string): string {
  return String(text).replace(/\\(x[0-9a-fA-F]{2}|r|n|t|0|\\)/g, (match, seq) => {
    if (seq.charAt(0) === 'x' || seq.charAt(0) === 'X') {
      return String.fromCharCode(parseInt(seq.slice(1), 16));
    }
    switch (seq) {
      case 'r': return '\r';
      case 'n': return '\n';
      case 't': return '\t';
      case '0': return '\x00';
    }
    return match;
  });
}

/**
 * Serial Monitor 宿主：组合 MonitorRegistry（元数据/持久化）与每监视器运行时；
 * 对上（provider/bridge/状态栏）提供统一的监视与操作入口。
 */
export class MonitorHost implements vscode.Disposable {
  private readonly _runtimes = new Map<string, MonitorRuntime>();
  private readonly _sessions = new Map<string, TerminalSession>();
  /** 共用快捷指令的最近已知值（跨窗口变更检测用，见 hasSharedQuickCommandsChanged） */
  private _sharedQuickCommandsCache: QuickCommand[] = [];

  constructor(
    private readonly _registry: MonitorRegistry,
    private readonly _onEvent: (event: MonitorHostEvent) => void,
  ) {
    for (const meta of _registry.list()) {
      this._spawn(meta);
    }
  }

  static create(context: vscode.ExtensionContext, onEvent: (event: MonitorHostEvent) => void): MonitorHost {
    const storage: MonitorStorage = {
      get: <T>(key: string, defaultValue: T): T => context.globalState.get<T>(key, defaultValue),
      update: (key: string, value: unknown) => context.globalState.update(key, value),
    };
    const registry = new MonitorRegistry(storage);
    return new MonitorHost(registry, onEvent);
  }

  dispose(): void {
    for (const rt of this._runtimes.values()) {
      this._stopPeriodic(rt);
      this._clearTriggerTimers(rt);
      this._stopSequenceSilent(rt);
      rt.session.dispose();
      void rt.manager.disconnect();
    }
    this._runtimes.clear();
  }

  get registry(): MonitorRegistry {
    return this._registry;
  }

  list(): MonitorViewInfo[] {
    return this._registry.list().map((meta) => this.viewInfo(meta));
  }

  runtime(id: string): MonitorRuntime | undefined {
    return this._runtimes.get(id);
  }

  runtimeByRef(ref: number | string): MonitorRuntime | undefined {
    const meta = this._registry.resolve(ref);
    return meta ? this._runtimes.get(meta.id) : undefined;
  }

  /** 主监视器（列表第一个）：P1/P2 阶段 bridge 与端口扫描的兼容绑定目标 */
  primary(): MonitorRuntime {
    const first = this._registry.list()[0];
    return this._runtimes.get(first.id)!;
  }

  viewInfo(meta: MonitorMeta): MonitorViewInfo {
    const rt = this._runtimes.get(meta.id)!;
    const cfg = rt.manager.config;
    return {
      id: meta.id,
      index: meta.index,
      name: meta.name,
      connected: rt.manager.isConnected,
      port: rt.manager.isConnected ? rt.manager.currentPath : cfg.port,
      baudRate: rt.manager.currentBaudRate || cfg.baudRate,
      parity: cfg.parity,
    };
  }

  createMonitor(name?: string): MonitorViewInfo {
    const meta = this._registry.create(name);
    this._spawn(meta);
    this._emitMetas();
    return this.viewInfo(meta);
  }

  deleteMonitor(id: string): void {
    const rt = this._runtimes.get(id);
    if (!rt) { return; }
    // 静默断开 → 释放会话 → 删除元数据
    this._stopPeriodic(rt);
    void rt.manager.disconnect();
    rt.session.dispose();
    this._runtimes.delete(id);
    this._registry.delete(id);
    this._emitMetas();
  }

  renameMonitor(id: string, name: string): MonitorViewInfo {
    const meta = this._registry.rename(id, name);
    this._emitMetas();
    return this.viewInfo(meta);
  }

  /**
   * 更新全局日志缓冲上限（serialagent-plus.logBufferKB 的运行时生效入口）：
   * 作用于所有监视器的 manager（钳制 1..10240KB），并广播 logBuffer 事件
   * （provider 收到后裁剪回放环并推送 webview）。工作区设置变更与 MCP 的
   * update_monitor_config(logBufferKB) 都走这里——该字段是全局设置，不是
   * 按监视器的配置。
   */
  updateLogBufferKB(kb: number): void {
    const clamped = Math.max(1, Math.min(10240, Math.floor(kb) || 1024));
    for (const rt of this._runtimes.values()) {
      rt.manager.updateSettings({ logBufferKB: clamped });
    }
    this._onEvent({ type: 'logBuffer', kb: clamped });
  }

  /**
   * 全局日志缓冲上限（含持久化）：MCP update_monitor_config(logBufferKB) 的入口。
   * 与工作区设置完全等效——写入 serialagent-plus.logBufferKB 配置（跨会话稳定，
   * 不会在下次打开面板时被 _initializeView 按工作区值重置），再运行时应用。
   */
  async setGlobalLogBufferKB(kb: number): Promise<void> {
    const clamped = Math.max(1, Math.min(10240, Math.floor(kb) || 1024));
    await vscode.workspace.getConfiguration('serialagent-plus')
      .update('logBufferKB', clamped, vscode.ConfigurationTarget.Global);
    // 配置更新会触发 onDidChangeConfiguration → handleLogBufferConfigChange，
    // 但为防事件丢失/去抖，仍直接应用一次（幂等）
    this.updateLogBufferKB(clamped);
  }

  /**
   * 多窗口同步：从共享存储刷新监视器（窗口聚焦时由扩展调用）。
   * 其他窗口的增删/重命名即时可见；运行时随之补建/清理
   * （清理与 deleteMonitor 同语义：静默断开 + 停周期/触发/序列）。
   */
  refreshMonitors(): boolean {
    if (!this._registry.refresh()) { return false; }
    const metas = this._registry.list();
    const alive = new Set(metas.map((m) => m.id));
    for (const [id, rt] of [...this._runtimes]) {
      if (!alive.has(id)) {
        this._stopPeriodic(rt);
        this._clearTriggerTimers(rt);
        this._stopSequenceSilent(rt);
        void rt.manager.disconnect();
        rt.session.dispose();
        this._runtimes.delete(id);
      } else {
        // 元数据对象换新引用（名称/序号以最新存储为准）；连接与显示设置仍由本窗运行时持有
        const fresh = this._registry.get(id);
        if (fresh && fresh !== rt.meta) {
          rt.meta = fresh;
          // 另一窗口可能修改了触发/顺序规则：同步运行时副本，保持匹配引擎与存储一致。
          // 触发规则变化时作废挂起的旧回复定时（与 setTriggers 语义一致）；
          // 顺序规则结构性变化（顺序号/HEX/数据/行数——与 setSequences 的判定一致）时
          // 停止运行中的序列：循环模式下运行中的序列持有启动时的行快照，不停止会
          // 按已删除的旧行无限发送，与面板显示的新行不一致
          if (JSON.stringify(fresh.triggers) !== JSON.stringify(rt.triggers)) {
            this._clearTriggerTimers(rt);
            rt.triggers = fresh.triggers.map((rule) => ({ ...rule }));
          }
          if (JSON.stringify(fresh.sequences) !== JSON.stringify(rt.sequences)) {
            const shape = (rows: SequenceRow[]) => JSON.stringify(rows.map(({ order, hex, data }) => ({ order, hex, data })));
            if (shape(fresh.sequences) !== shape(rt.sequences)) {
              this._stopSequence(rt, id);
            }
            rt.sequences = fresh.sequences.map((row) => ({ ...row }));
          }
        }
      }
    }
    for (const meta of metas) {
      if (!this._runtimes.has(meta.id)) { this._spawn(meta); }
    }
    this._emitMetas();
    return true;
  }

  /** 更新监视器显示类配置（bridge config 端点用）：manager 生效 + 持久化 */
  updateMonitorConfig(id: string, partial: Partial<SerialConfig>): SerialConfig {
    const rt = this._runtimes.get(id);
    if (rt) { rt.manager.updateSettings(partial); }
    return this._registry.updateConfig(id, partial);
  }

  /** 连接指定监视器；端口被其它监视器占用时拒绝并返回占用者描述 */
  async connect(id: string, config: SerialConfig): Promise<{ ok: boolean; error?: string }> {
    const rt = this._runtimes.get(id);
    if (!rt) { return { ok: false, error: `Monitor not found: ${id}` }; }
    const conflict = this._portOwner(config.port, id);
    if (conflict) {
      const error = `Port ${config.port} is already opened by ${conflict.index}=${conflict.name}. Disconnect it first.`;
      vscode.window.showErrorMessage(`[Serial Agent Plus] ${error}`);
      return { ok: false, error };
    }
    rt.manager.updateSettings(config);
    this._registry.updateConfig(id, config);
    const ok = await rt.manager.connect(config);
    return ok ? { ok: true } : { ok: false, error: 'Connect failed' };
  }

  /** 检查端口被哪个其它监视器占用（返回占用者元数据） */
  portConflict(port: string, excludeId: string): MonitorMeta | undefined {
    return this._portOwner(port, excludeId);
  }

  private _portOwner(port: string, excludeId: string): MonitorMeta | undefined {
    if (!port) { return undefined; }
    for (const rt of this._runtimes.values()) {
      if (rt.meta.id !== excludeId && rt.manager.isConnected && rt.manager.currentPath === port) {
        return rt.meta;
      }
    }
    return undefined;
  }

  private _spawn(meta: MonitorMeta): void {
    const manager = new SerialManager();
    const session = new TerminalSession({
      onTx: (bytes) => { this._onTx(meta.id, bytes); },
      onLines: (lines) => {
        this._onEvent({ type: 'logLines', monitorId: meta.id, lines, kind: 'text' });
        // 接收行触发匹配（文本显示模式：行即解码文本）
        const rt = this._runtimes.get(meta.id);
        if (rt) { this._matchTriggers(rt, meta.id, lines, false); }
      },
      onStateChange: () => {
        this._onEvent({ type: 'terminalState', monitorId: meta.id, state: session.snapshot() });
      },
    });
    manager.setCallbacks({
      onLog: (text) => { this._onManagerLog(meta.id, text); },
      onStatus: (connected, portPath, baudRate) => {
        const rt = this._runtimes.get(meta.id);
        if (rt) {
          if (connected) {
            // 连接成功：排空终端按键触发的待发字节
            this.flushPendingTerminalBytes(meta.id);
          } else {
            rt.session.resetEditing();
            rt.pendingTerminalBytes = null;
            rt.hexLogPending = ''; // 与 manager 断开时丢弃未提交 HEX 行为一致
            this._clearTriggerTimers(rt); // 断开后挂起的延时回复不再发出
            this._stopSequenceSilent(rt); // 断开后顺序发送停止
            // 断开时停止该监视器的周期发送，并广播状态（视口同步取消勾选）
            if (rt.periodic) {
              this._stopPeriodic(rt);
              this._emitPeriodicState(meta.id, false, rt.periodicIntervalMs);
            }
          }
        }
        this._onEvent({ type: 'status', monitorId: meta.id, connected, port: portPath ?? '', baudRate: baudRate ?? 0 });
      },
      onError: (msg) => { this._onEvent({ type: 'error', monitorId: meta.id, message: msg }); },
      onCounterUpdate: (rx, tx) => { this._onEvent({ type: 'counters', monitorId: meta.id, rx, tx }); },
    });
    manager.updateSettings(meta.config);
    const hexLogPendingChunks: string[] = [];
    this._runtimes.set(meta.id, {
      meta,
      manager,
      session,
      pendingTerminalBytes: null,
      hexLogPendingChunks,
      get hexLogPending(): string { return hexLogPendingChunks.join(''); },
      set hexLogPending(value: string) {
        hexLogPendingChunks.length = 0;
        if (value) { hexLogPendingChunks.push(value); }
      },
      triggers: meta.triggers.map((rule) => ({ ...rule })),
      sequences: meta.sequences.map((row) => ({ ...row })),
      triggerTimers: new Map(),
      sequence: null,
      periodicIntervalMs: 1000,
      periodic: null,
    });
  }

  /** 周期发送的对外状态（新视口初始化时同步勾选与周期） */
  periodicState(id: string): { enabled: boolean; intervalMs: number } {
    const rt = this._runtimes.get(id);
    return {
      enabled: !!rt?.periodic?.timer,
      intervalMs: rt?.periodicIntervalMs ?? 1000,
    };
  }

  /**
   * 周期发送（宿主侧唯一定时器）：视口发来启停/参数更新，宿主运行定时器，
   * 状态经 periodicState 广播到所有视口——两侧界面表现完全一致且不会双发。
   */
  setPeriodicSend(
    id: string,
    opts: {
      enabled: boolean; intervalMs?: number; text?: string; payload?: string; hexSend?: boolean; echo?: boolean;
    },
  ): void {
    const rt = this._runtimes.get(id);
    if (!rt) { return; }

    if (!opts.enabled || !rt.manager.isConnected) {
      // 关闭，或未连接时请求开启：一律按关闭处理并广播（视口同步取消勾选）
      const intervalMs = Math.max(10, Math.floor(opts.intervalMs ?? rt.periodicIntervalMs));
      rt.periodicIntervalMs = intervalMs;
      this._stopPeriodic(rt);
      this._emitPeriodicState(id, false, intervalMs);
      return;
    }

    const intervalMs = Math.max(10, Math.floor(opts.intervalMs ?? rt.periodicIntervalMs));
    rt.periodicIntervalMs = intervalMs;
    const previousInterval = rt.periodic?.intervalMs;
    if (!rt.periodic) {
      rt.periodic = {
        timer: null,
        intervalMs,
        text: opts.text ?? '',
        payload: opts.payload ?? opts.text ?? '',
        hexSend: opts.hexSend ?? false,
        echo: opts.echo ?? false,
      };
    } else {
      rt.periodic.intervalMs = intervalMs;
      if (opts.text !== undefined) {
        rt.periodic.text = opts.text;
        if (opts.payload === undefined) { rt.periodic.payload = opts.text; }
      }
      if (opts.payload !== undefined) { rt.periodic.payload = opts.payload; }
      if (opts.hexSend !== undefined) { rt.periodic.hexSend = opts.hexSend; }
      if (opts.echo !== undefined) { rt.periodic.echo = opts.echo; }
    }
    // 定时器不存在或周期变化时（重）启动；仅更新文本时不重启、保持节拍相位
    if (!rt.periodic.timer || previousInterval !== intervalMs) {
      if (rt.periodic.timer) { clearInterval(rt.periodic.timer); }
      rt.periodic.timer = setInterval(() => this._periodicTick(id), intervalMs);
    }
    this._emitPeriodicState(id, true, intervalMs);
  }

  private _periodicTick(id: string): void {
    const rt = this._runtimes.get(id);
    if (!rt || !rt.periodic) { return; }
    if (!rt.manager.isConnected) {
      const intervalMs = rt.periodicIntervalMs;
      this._stopPeriodic(rt);
      this._emitPeriodicState(id, false, intervalMs);
      return;
    }
    const { text, payload, hexSend, echo } = rt.periodic;
    if (!text.trim()) { return; } // 空草稿：跳过本拍（与旧行为一致）
    void rt.manager.send(payload, hexSend, rt.manager.config.lineEnding);
    // 回显时间戳在发送时刻由宿主统一打点（周期发送后台运行时尤其重要：
    // 消息跨进程到 webview 再取时钟会晚几毫秒）
    const tsPrefix = rt.manager.config.showTimestamp ? `${this._logTimestamp()} ` : '';
    this._onEvent({ type: 'periodicTick', monitorId: id, text, payload, hexSend, echo, tsPrefix });
  }

  private _stopPeriodic(rt: MonitorRuntime): void {
    if (rt.periodic?.timer) { clearInterval(rt.periodic.timer); }
    rt.periodic = null;
  }

  /** 更新触发发送规则：写注册表（持久化）+ 同步运行时副本，挂起的延时回复作废 */
  setTriggers(id: string, rules: TriggerRule[]): TriggerRule[] {
    const rt = this._runtimes.get(id);
    const saved = this._registry.updateTriggers(id, rules);
    if (rt) {
      this._clearTriggerTimers(rt);
      rt.triggers = saved.map((rule) => ({ ...rule }));
    }
    return saved;
  }

  private _clearTriggerTimers(rt: MonitorRuntime): void {
    for (const timer of rt.triggerTimers.values()) { clearTimeout(timer); }
    rt.triggerTimers.clear();
  }

  /**
   * 接收行触发匹配：每行对每条生效规则做"包含"比较；
   * 命中后按该规则延时发送回复（新的命中重置同一规则的待发定时，避免积压轰炸）。
   * @param hexDisplay 该监视器是否处于 HEX 显示模式（行内容为 hex 字节文本）
   */
  private _matchTriggers(rt: MonitorRuntime, monitorId: string, lines: string[], hexDisplay: boolean): void {
    if (rt.triggers.length === 0 || !rt.manager.isConnected) { return; }
    for (const line of lines) {
      if (!line) { continue; }
      for (let i = 0; i < rt.triggers.length; i++) {
        const rule = rt.triggers[i];
        if (!rule.enabled || !rule.trigger.trim() || !rule.reply) { continue; }
        if (!this._triggerMatches(rule, line, hexDisplay, rt.manager.config.encoding)) { continue; }
        const existing = rt.triggerTimers.get(i);
        if (existing) { clearTimeout(existing); }
        const timer = setTimeout(() => {
          rt.triggerTimers.delete(i);
          this._fireTrigger(monitorId, rule);
        }, rule.delayMs);
        rt.triggerTimers.set(i, timer);
      }
    }
  }

  /** 触发内容与接收行的"包含"匹配（HEX 规则按字节序列，字符规则按解码文本） */
  private _triggerMatches(
    rule: TriggerRule,
    line: string,
    hexDisplay: boolean,
    encoding: SerialEncoding,
  ): boolean {
    if (rule.hex) {
      const hexStr = rule.trigger.replace(/\s+/g, '');
      if (!hexStr.length || !/^[0-9a-fA-F]+$/.test(hexStr) || hexStr.length % 2 !== 0) { return false; }
      const needle = Buffer.from(hexStr, 'hex');
      const hay = hexDisplay
        ? Buffer.from(line.replace(/\s+/g, ''), 'hex')
        : encodeSerialText(line, encoding);
      return hay.length > 0 && hay.includes(needle);
    }
    const hayText = hexDisplay
      ? decodeSerialText(Buffer.from(line.replace(/\s+/g, ''), 'hex'), encoding)
      : line;
    return hayText.includes(rule.trigger);
  }

  /**
   * 发送数据并按来源标签回显（`<label>>>` / `<label> HEX>>`，所有视口可见，
   * MCP 日志缓冲同步记录）。label 例：TRIGGER / SEQ。
   * 文本模式先解释 `\r` `\n` `\t` `\0` `\xNN` `\\` 转义再落串口（与手动/周期
   * 发送一致），回显显示原始输入文本。
   */
  private _sendAndEchoLog(id: string, data: string, hex: boolean, label: string): void {
    const rt = this._runtimes.get(id);
    if (!rt || !rt.manager.isConnected) { return; }
    void rt.manager.send(hex ? data : unescapeSendText(data), hex, rt.manager.config.lineEnding);
    // 回显时间戳在发送时刻由宿主统一打点（与接收行同源），webview 不再本地取时钟
    const showTimestamp = rt.manager.config.showTimestamp;
    const tsPrefix = showTimestamp ? `${this._logTimestamp()} ` : '';
    const body = hex ? `${tsPrefix}${label} HEX>> ${normalizeHexInput(data)}` : `${tsPrefix}${label}>> ${data}`;
    this._onEvent({
      type: 'logLines',
      monitorId: id,
      lines: [body],
      kind: 'echo',
      ...(showTimestamp ? { timestamped: true } : {}),
    });
  }

  /** 发送触发回复并回显（TRIGGER>> / TRIGGER HEX>>，与手动/周期 TX>> 区分） */
  private _fireTrigger(monitorId: string, rule: TriggerRule): void {
    this._sendAndEchoLog(monitorId, rule.reply, rule.hex, 'TRIGGER');
  }

  /** 立即发送某条顺序数据并回显（SEQ>> / SEQ HEX>>；数据为空时忽略） */
  sendSequenceRow(id: string, data: string, hex: boolean): void {
    if (!data.trim()) { return; }
    this._sendAndEchoLog(id, data, hex, 'SEQ');
  }

  /** 更新某监视器快捷指令：写注册表（持久化）并返回规整后的列表 */
  setQuickCommands(id: string, commands: unknown[]): QuickCommand[] {
    return this._registry.updateQuickCommands(id, commands as QuickCommand[]);
  }

  /** 读取全局（共用）快捷指令（quickCommandsScope=shared 的数据源） */
  getSharedQuickCommands(): QuickCommand[] {
    return this._registry.getSharedQuickCommands();
  }

  /**
   * 共用快捷指令跨窗口同步检测：对比内存副本与共享存储（他窗写过的最新值）。
   * 返回 true 表示他窗修改过（调用方应把新列表广播给本窗 webview）。
   * 调用时机：窗口聚焦（refreshMonitors 之后——监视器无变化时它会提前返回，
   * shared 键的变化需要独立检测）。
   */
  hasSharedQuickCommandsChanged(): boolean {
    const stored = this._registry.getSharedQuickCommands();
    const changed = JSON.stringify(stored) !== JSON.stringify(this._sharedQuickCommandsCache);
    this._sharedQuickCommandsCache = stored.map((command) => ({ ...command }));
    return changed;
  }

  /** 更新全局（共用）快捷指令：写注册表（持久化）并返回规整后的列表 */
  setSharedQuickCommands(commands: unknown[]): QuickCommand[] {
    return this._registry.setSharedQuickCommands(commands as QuickCommand[]);
  }

  /** 更新顺序发送行：写注册表（持久化）+ 同步运行时副本；结构变化时停止运行中的序列 */
  setSequences(id: string, rows: SequenceRow[]): { rows: SequenceRow[]; structuralChange: boolean } {
    const rt = this._runtimes.get(id);
    const saved = this._registry.updateSequences(id, rows);
    if (rt) {
      rt.sequences = saved.rows.map((row) => ({ ...row }));
      if (saved.structuralChange) {
        this._stopSequence(rt, id);
      }
    }
    return saved;
  }

  /** 启停顺序发送：按 order 升序逐行发送（order 0 的行不参与），断开/编辑规则时停止 */
  runSequence(id: string, run: boolean, loop = false): void {
    const rt = this._runtimes.get(id);
    if (!rt) { return; }
    if (!run) {
      this._stopSequence(rt, id);
      return;
    }
    if (rt.sequence) { return; } // 已在运行
    const rows = rt.sequences
      .filter((row) => row.order > 0 && row.data.trim())
      .sort((a, b) => a.order - b.order);
    if (rows.length === 0 || !rt.manager.isConnected) {
      this._emitSequenceState(id, false);
      return;
    }
    rt.sequence = { timer: null, index: 0, loop, rows };
    this._emitSequenceState(id, true);
    this._sequenceStep(id);
  }

  /** 顺序发送单步：发送当前行，按该行延时调度下一行；循环模式在末行后回到第一行 */
  private _sequenceStep(id: string): void {
    const rt = this._runtimes.get(id);
    if (!rt || !rt.sequence) { return; }
    if (!rt.manager.isConnected) {
      this._stopSequence(rt, id);
      return;
    }
    const { rows, index } = rt.sequence;
    const row = rows[index];
    this._sendAndEchoLog(id, row.data, row.hex, 'SEQ');
    const nextIndex = index + 1;
    const finished = nextIndex >= rows.length;
    if (finished && !rt.sequence.loop) {
      this._stopSequence(rt, id);
      return;
    }
    rt.sequence.index = finished ? 0 : nextIndex;
    rt.sequence.timer = setTimeout(() => {
      if (!rt.sequence) { return; } // 已被停止
      rt.sequence.timer = null;
      this._sequenceStep(id);
    }, row.delayMs);
  }

  /** 停止顺序发送并广播状态（视口 Run 按钮复位） */
  private _stopSequence(rt: MonitorRuntime, id: string): void {
    if (rt.sequence?.timer) { clearTimeout(rt.sequence.timer); }
    rt.sequence = null;
    this._emitSequenceState(id, false);
  }

  /** 静默停止（dispose/断开时用，不发广播） */
  private _stopSequenceSilent(rt: MonitorRuntime): void {
    if (rt.sequence?.timer) { clearTimeout(rt.sequence.timer); }
    rt.sequence = null;
  }

  private _emitSequenceState(id: string, running: boolean): void {
    this._onEvent({ type: 'sequenceState', monitorId: id, running });
  }

  private _emitPeriodicState(id: string, enabled: boolean, intervalMs: number): void {
    this._onEvent({ type: 'periodicState', monitorId: id, enabled, intervalMs });
  }

  /** 终端字节落串口：未连接时暂存并触发连接（连接成功后由 provider 排空） */
  private _onTx(id: string, bytes: string): void {
    const rt = this._runtimes.get(id);
    if (!rt) { return; }
    if (rt.manager.isConnected) {
      void rt.manager.send(bytes, false, 'none');
    } else if (rt.pendingTerminalBytes === null) {
      // 首次入队才请求连接；后续字节（如多行粘贴）追加到同一批，避免重复发起连接
      rt.pendingTerminalBytes = bytes;
      this._onEvent({ type: 'terminalConnectRequest', monitorId: id });
    } else {
      rt.pendingTerminalBytes += bytes;
    }
  }

  /** 连接建立后排空该监视器的待发终端字节 */
  flushPendingTerminalBytes(id: string): void {
    const rt = this._runtimes.get(id);
    if (!rt || rt.pendingTerminalBytes === null || !rt.manager.isConnected) { return; }
    const bytes = rt.pendingTerminalBytes;
    rt.pendingTerminalBytes = null;
    void rt.manager.send(bytes, false, 'none');
  }

  /** 回显/日志行时间戳前缀（宿主统一打点：与 provider 显示环/自动保存同格式同源） */
  private _logTimestamp(): string {
    const now = new Date();
    return `[${now.toTimeString().split(' ')[0]}.${String(now.getMilliseconds()).padStart(3, '0')}]`;
  }

  private _onManagerLog(id: string, text: string): void {
    const rt = this._runtimes.get(id);
    if (!rt) { return; }
    if (/MCP TX(?: HEX)?>> /.test(text)) {
      // MCP 发送回显：直接作为 echo 日志行，不进终端行模拟
      const cleaned = text.replace(/\u001b\[[0-9;?]*[A-Za-z]/g, '').replace(/\n$/, '');
      // 时间戳在宿主侧统一打点（与接收行/其他回显同源）
      const showTimestamp = rt.manager.config.showTimestamp;
      const tsPrefix = showTimestamp ? `${this._logTimestamp()} ` : '';
      this._onEvent({
        type: 'logLines',
        monitorId: id,
        lines: [`${tsPrefix}${cleaned}`],
        kind: 'echo',
        ...(showTimestamp ? { timestamped: true } : {}),
      });
      return;
    }
    if (rt.manager.config.hexMode) {
      this._feedHexLog(rt, id, text);
      return;
    }
    if (/\u001b\[2J/.test(text)) {
      rt.session.clearLive();
      this._onEvent({ type: 'clearScreen', monitorId: id });
      return;
    }
    rt.session.feed(stripOsc(text));
  }

  /**
   * HEX 显示模式接收路由：数据直接进日志区，不经过终端实时行——
   * 避免"接收数据先填进终端输入行、空闲换行时再被清走"的观感。
   * manager 的增量（partial flush，不带换行）在此累积；空闲换行提交时
   * 只发一个 '\n'，据此冲刷成一条完整日志行（与 MCP 日志缓冲同一行边界）。
   */
  private _feedHexLog(rt: MonitorRuntime, id: string, text: string): void {
    const chunks = rt.hexLogPendingChunks;
    if (text === '\n') {
      const line = chunks.join('');
      chunks.length = 0;
      if (line) {
        this._onEvent({ type: 'logLines', monitorId: id, lines: [line], kind: 'text' });
        // 接收行触发匹配（HEX 显示模式：行内容为 hex 字节文本）
        this._matchTriggers(rt, id, [line], true);
      }
      return;
    }
    if (text.endsWith('\n')) {
      // 完整消息行（警告 / 重连提示等）：先冲刷未提交的 HEX 行，再提交该行。
      // 个别消息自带结尾 \n（如重连提示），可能产生多条行/空行，按行拆分提交
      const pending = chunks.join('');
      chunks.length = 0;
      const lines: string[] = [];
      if (pending) { lines.push(pending); }
      for (const segment of text.replace(/\n+$/, '').split('\n')) {
        lines.push(stripOsc(segment));
      }
      this._onEvent({ type: 'logLines', monitorId: id, lines, kind: 'text' });
      return;
    }
    chunks.push(text);
  }

  private _emitMetas(): void {
    this._onEvent({ type: 'metas', monitors: this.list() });
  }
}

export type MonitorHostEvent =
  | { type: 'metas'; monitors: MonitorViewInfo[] }
  | { type: 'status'; monitorId: string; connected: boolean; port: string; baudRate: number }
  | { type: 'logLines'; monitorId: string; lines: string[]; kind: 'text' | 'echo'; timestamped?: boolean }
  | { type: 'terminalState'; monitorId: string; state: ReturnType<TerminalSession['snapshot']> }
  | { type: 'counters'; monitorId: string; rx: number; tx: number }
  | { type: 'error'; monitorId: string; message: string }
  | { type: 'clearScreen'; monitorId: string }
  | { type: 'terminalConnectRequest'; monitorId: string }
  | { type: 'periodicState'; monitorId: string; enabled: boolean; intervalMs: number }
  | { type: 'logBuffer'; kb: number }
  | {
      type: 'periodicTick'; monitorId: string; text: string; payload: string; hexSend: boolean; echo: boolean; tsPrefix: string;
    }
  | { type: 'sequenceState'; monitorId: string; running: boolean };
