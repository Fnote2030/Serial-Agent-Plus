// @ts-check

/**
 * Serial Agent Plus 侧边栏 Webview 脚本
 *
 * P0 目标：
 * - 日志工具条：搜索、冻结、自动滚动、复制、保存
 * - 常用发送区：命令预设的一键发送和管理
 * - 连接配置预设：保存和快速切换常用串口配置
 * - 空状态引导：未连接时给出下一步提示
 */

(function () {
  // @ts-ignore
  const vscode = acquireVsCodeApi();
  // 供 HTML 模板里的全局错误上报探针复用：VS Code 的 acquireVsCodeApi 只允许调用
  // 一次（二次调用抛错），探针在错误时刻必须用这里的已获取实例
  window.__serialAgentVscodeApi = vscode;

  const MAX_HISTORY = 20;
  // 显示缓冲上限按 UTF-8 总字节数限制，大小来自后台配置项 serialagent-plus.logBufferKB
  // （默认 1024=1MB，最大 10240=10MB），由扩展侧推送（restoreConfig / updateLogBuffer）
  let logBufferKB = 1024;
  const utf8Encoder = new TextEncoder();
  const utf8ByteLength = (text) => utf8Encoder.encode(text).length;

  // 日志区 DOM 渲染行数上限（serialagent-plus.logRenderLines，扩展侧推送）。
  // 0 = 与数据桶一致（渲染缓冲内全部行，大日志时可能卡顿）
  let logRenderLines = 1000;
  function renderLineCap() {
    return logRenderLines > 0 ? logRenderLines : Infinity;
  }

  function logRenderBytesLimit() {
    return Math.max(1, Math.min(10240, logBufferKB)) * 1024;
  }
  const DEFAULT_NORMAL_SEND_HEIGHT = 38;

  /**
   * @typedef {{ text: string; kind: 'text' | 'echo' }} LogEntry
   */

  /**
   * @typedef {{ id: string; label: string; value: string; hexSend?: boolean }} QuickCommand
   */

  const statusDot = document.getElementById('status-dot');
  const statusText = document.getElementById('status-text');
  const monitorPortChip = document.getElementById('monitor-port-chip');
  const monitorBaudChip = document.getElementById('monitor-baud-chip');
  const monitorParityChip = document.getElementById('monitor-parity-chip');

  const PARITY_LABELS = { none: 'None', even: 'Even', odd: 'Odd', mark: 'Mark', space: 'Space' };
  const rxCountEl = document.getElementById('rx-count');
  const txCountEl = document.getElementById('tx-count');
  const monitorConnectBtn = document.getElementById('btn-monitor-connect');
  const accordionHeaders = Array.from(document.querySelectorAll('.accordion-header'));
  const accordionPanels = Array.from(document.querySelectorAll('.accordion-panel'));

  /** @type {HTMLSelectElement | null} */
  const portSelect = /** @type {HTMLSelectElement} */ (document.getElementById('port-select'));
  /** @type {HTMLInputElement | null} */
  const baudrateInput = /** @type {HTMLInputElement} */ (document.getElementById('baudrate-input'));
  /** @type {HTMLSelectElement | null} */
  const baudratePresetSelect = /** @type {HTMLSelectElement} */ (document.getElementById('baudrate-preset-select'));
  /** @type {HTMLSelectElement | null} */
  const databitsSelect = /** @type {HTMLSelectElement} */ (document.getElementById('databits-select'));
  /** @type {HTMLSelectElement | null} */
  const paritySelect = /** @type {HTMLSelectElement} */ (document.getElementById('parity-select'));
  /** @type {HTMLSelectElement | null} */
  const stopbitsSelect = /** @type {HTMLSelectElement} */ (document.getElementById('stopbits-select'));
  /** @type {HTMLSelectElement | null} */
  const flowControlSelect = /** @type {HTMLSelectElement} */ (document.getElementById('flow-control-select'));
  /** @type {HTMLSelectElement | null} */
  const lineEndingSelect = /** @type {HTMLSelectElement} */ (document.getElementById('line-ending-select'));
  /** @type {HTMLSelectElement | null} */
  const encodingSelect = /** @type {HTMLSelectElement} */ (document.getElementById('encoding-select'));
  const rxIdleWrapInput = /** @type {HTMLInputElement} */ (document.getElementById('rx-idle-wrap-input'));

  const refreshBtn = document.getElementById('btn-refresh');
  const clearBtn = document.getElementById('btn-clear');
  const configDrawer = document.getElementById('serial-config-drawer');
  const configToggleBtn = document.getElementById('btn-config-toggle');
  const optPeriodicSend = document.getElementById('opt-periodic-send');
  const periodicIntervalInput = document.getElementById('periodic-interval-input');

  /** @type {HTMLInputElement | null} */
  const optTimestamp = /** @type {HTMLInputElement} */ (document.getElementById('opt-timestamp'));
  /** @type {HTMLInputElement | null} */
  const optHex = /** @type {HTMLInputElement} */ (document.getElementById('opt-hex'));
  /** @type {HTMLInputElement | null} */
  const optHexSend = /** @type {HTMLInputElement} */ (document.getElementById('opt-hex-send'));
  /** @type {HTMLInputElement | null} */
  const optEcho = /** @type {HTMLInputElement} */ (document.getElementById('opt-echo'));
  /** @type {HTMLInputElement | null} */
  const optAutoScroll = /** @type {HTMLInputElement} */ (document.getElementById('opt-auto-scroll'));

  const logArea = document.getElementById('log-area');
  const logEmptyState = document.getElementById('log-empty-state');
  /** @type {HTMLInputElement | null} */
  const logSearchInput = /** @type {HTMLInputElement} */ (document.getElementById('log-search'));
  const freezeBtn = document.getElementById('btn-freeze');
  const copyLogBtn = document.getElementById('btn-copy-log');
  const copyLogMoreBtn = document.getElementById('btn-copy-log-more');
  const copyLogMenu = document.getElementById('copy-log-menu');
  const copyAllBtn = document.getElementById('btn-copy-all');
  const copyVisibleBtn = document.getElementById('btn-copy-visible');
  const copyRawHexBtn = document.getElementById('btn-copy-raw-hex');
  const saveLogBtn = document.getElementById('btn-save-log');
  const saveLogMoreBtn = document.getElementById('btn-save-log-more');
  const saveLogMenu = document.getElementById('save-log-menu');
  const saveAllBtn = document.getElementById('btn-save-all');
  const saveVisibleBtn = document.getElementById('btn-save-visible');
  const saveRawHexBtn = document.getElementById('btn-save-raw-hex');

  /** @type {HTMLTextAreaElement | null} */
  const sendInput = /** @type {HTMLTextAreaElement} */ (document.getElementById('send-input'));
  /** @type {HTMLButtonElement | null} */
  const sendBtn = /** @type {HTMLButtonElement} */ (document.getElementById('btn-send'));
  const historyDropdown = document.getElementById('history-dropdown');
  const historyToggle = document.getElementById('history-toggle');
  const historyMenu = document.getElementById('history-menu');
  const resizeHandle = document.getElementById('resize-handle');
  const sendSection = document.getElementById('send-section');
  const contentWrapper = document.querySelector('.content-wrapper');

  const quickCommandBar = document.querySelector('.quick-command-bar');
  const quickCommandList = document.getElementById('quick-command-list');
  const quickCommandManageList = document.getElementById('quick-command-manage-list');
  /** @type {HTMLInputElement | null} */
  const quickCommandLabelInput = /** @type {HTMLInputElement} */ (document.getElementById('quick-command-label'));
  /** @type {HTMLInputElement | null} */
  const quickCommandValueInput = /** @type {HTMLTextAreaElement} */ (document.getElementById('quick-command-value'));
  /** @type {HTMLInputElement | null} */
  const quickCommandHexInput = /** @type {HTMLInputElement} */ (document.getElementById('quick-command-hex'));
  const quickCommandSaveBtn = document.getElementById('btn-quick-command-save');
  const quickCommandResetBtn = document.getElementById('btn-quick-command-reset');
  const quickCommandEditor = document.getElementById('quick-command-editor');

  const monitorTabs = document.getElementById('monitor-tabs');
  const monitorTabsSlider = document.getElementById('monitor-tabs-slider');
  const monitorTabsThumb = monitorTabsSlider?.querySelector('.monitor-tabs-slider-thumb') ?? null;
  const monitorAddBtn = document.getElementById('btn-add-monitor');
  const monitorExpandBtn = document.getElementById('btn-monitor-expand');
  const monitorNameTitle = document.getElementById('monitor-name-title');

  // 高级显示配置（Encoding / Trigger Send）：日志区上方可展开收起
  const advancedDisplayBtn = document.getElementById('btn-advanced-display');
  const displayAdvancedPanel = document.getElementById('display-advanced-panel');
  const triggerList = document.getElementById('trigger-list');
  const sequenceList = document.getElementById('sequence-list');
  const sequenceRunBtn = document.getElementById('btn-sequence-run');
  const sequenceCycleInput = /** @type {HTMLInputElement | null} */ (document.getElementById('seq-cycle'));

  // 自动保存日志（按监视器配置）
  const autoSaveEnabledInput = /** @type {HTMLInputElement | null} */ (document.getElementById('autosave-enabled'));
  const autoSaveEveryInput = /** @type {HTMLInputElement | null} */ (document.getElementById('autosave-every-lines'));
  const autoSaveClearInput = /** @type {HTMLInputElement | null} */ (document.getElementById('autosave-clear-after'));
  const autoSaveDirInput = /** @type {HTMLInputElement | null} */ (document.getElementById('autosave-dir-input'));
  const autoSaveBrowseBtn = document.getElementById('btn-autosave-browse');

  // ---- 面板 i18n（高级显示面板；语言由扩展按 serialagent-plus.language 推送）----
  const PanelI18n = /** @type {any} */ (window).PanelI18n;
  let panelLanguage = 'en';
  function t(key) {
    if (!PanelI18n || typeof PanelI18n.t !== 'function') { return key; }
    return PanelI18n.t(panelLanguage, key);
  }

  /**
   * 应用静态 HTML 文案：模板里带 data-i18n* 的元素按当前语言刷新
   * （text / title / placeholder / aria-label 各自独立，便于只标注可翻译项）。
   */
  function applyStaticI18n() {
    document.querySelectorAll('[data-i18n]').forEach((el) => { el.textContent = t(el.getAttribute('data-i18n')); });
    document.querySelectorAll('[data-i18n-title]').forEach((el) => { el.title = t(el.getAttribute('data-i18n-title')); });
    document.querySelectorAll('[data-i18n-ph]').forEach((el) => { el.placeholder = t(el.getAttribute('data-i18n-ph')); });
    document.querySelectorAll('[data-i18n-aria]').forEach((el) => { el.setAttribute('aria-label', t(el.getAttribute('data-i18n-aria'))); });
  }

  /**
   * 延时/周期类数值输入：滚轮步进 + 悬停自动聚焦（无需先点击）。
   * 触发/顺序行的延时输入按 10ms 步长（动态行，滚动时按行内当前值调整）。
   */
  function bindDelayWheel(input, options) {
    if (!input) { return; }
    const min = options?.min ?? 0;
    const max = options?.max ?? 600000;
    const step = options?.step ?? 10;
    input.addEventListener('mouseenter', () => {
      input.focus({ preventScroll: true });
    });
    input.addEventListener('wheel', (event) => {
      event.preventDefault();
      const current = parseInt(input.value, 10) || 0;
      const next = event.deltaY > 0 ? current - step : current + step;
      input.value = String(Math.max(min, Math.min(max, next)));
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new Event('change', { bubbles: true }));
    }, { passive: false });
  }

  let editingQuickCommandId = '';
  let frozenLog = false;
  let activeLogFilter = '';
  // 触发/顺序行"有用户编辑未落盘"脏标记。声明必须在任何渲染路径之前：
  // 初始化序列 restoreWebviewState → setAdvancedPanelOpen → renderTriggerList
  // 在模块后续代码执行前就会触发渲染（let 的 TDZ 会在此前访问时直接崩溃，
  // 导致整个 webview JS 失效——面板只剩静态 HTML，消息链路全断）
  let triggerEditDirty = false;
  let sequenceEditDirty = false;
  /** 快捷指令维护模式（serialagent-plus.quickCommandsScope）：shared=共用（默认）/ per-monitor=按监视器 */
  let qcScope = 'shared';
  /** shared 模式的共用快捷指令（所有监视器显示/编辑同一份） */
  let sharedQuickCommands = [];
  let normalSendHeight;
  /** 标题行重命名进行中：renderMonitors 不覆盖正在编辑的输入框 */
  let titleRenameActive = false;
  /** 最近一次 Ctrl/Cmd+V 按键时间：同一次按键还会触发 DOM paste 事件，需去重 */
  let lastPasteKeyAt = 0;
  /** 最近一次已应用的 DOM paste 时间：少数平台先派发 paste 再派发 keydown，反向去重 */
  let lastPasteEventAt = 0;
  /** 连接成功时是否自动收起 Config 抽屉（后台设置，默认关闭） */
  let collapseConfigOnConnect = false;
  // 删除监视器确认（serialagent-plus.confirmDeleteMonitor，扩展侧经 uiOptions 推送）
  let confirmDeleteMonitor = false;

  // ---- 多监视器状态：列表 + 按监视器分桶 ----
  /** @type {{ id: string; index: number; name: string; connected: boolean; port: string; baudRate: number; parity: string }[]} */
  let monitors = [];
  let activeMonitorId = '';
  let pendingPort = ''; // updatePorts 到达前保留的目标端口（如恢复的配置）

  /**
   * 日志桶的扁平存储：文本与类型分平行数组（避免逐行对象开销），head 之前的条目是已淘汰死区，
   * evicted 记录累计淘汰数（绝对下标 = evicted + 相对偏移，压缩数组不影响该语义）
   * @typedef {{ texts: string[]; kinds: boolean[]; head: number; bytes: number; evicted: number }} LogStore
   * @typedef {{ id: string; enabled: boolean; hex: boolean; trigger: string; reply: string; delayMs: number }} TriggerRule
   * @typedef {{ log: LogStore; sendHistory: string[];
   *             sendDraft: string; connected: boolean; pendingSendAfterConnect: boolean;
   *             rxCount: number; txCount: number; statusText: string; statusConnected: boolean;
   *             statusPort: string; statusBaud: number; statusParity: string;
   *             periodic: { enabled: boolean; intervalMs: number };
   *             snapshotRequested: boolean;
   *             triggers: TriggerRule[];
   *             sequences: SequenceRow[];
   *             quickCommands: QuickCommand[];
   *             autoSave: { enabled: boolean; everyLines: number; directory: string; clearAfterSave: boolean };
   *             sequenceRunning: boolean;
   *             sequenceLoop: boolean;
   *             configDrawerOpen: boolean; advancedOpen: boolean; historyOpen: boolean;
   *             qcManageOpen: boolean; panelsSeeded: boolean;
   *             terminal: { liveLine: string; buffer: string; caret: number; deviceLine: string | null } }} MonitorBucket
   */
  /** @type {Object<string, MonitorBucket>} */
  const buckets = /** @type {Record<string, MonitorBucket>} */ ({});

  const TRIGGER_ROW_MAX = 20;
  const TRIGGER_ROW_MIN = 2; // 展示默认行数（不足时补空行；保存后仍为实际行数）
  const SEQUENCE_ROW_MAX = 20;
  const SEQUENCE_ROW_MIN = 2; // 展示默认行数（不足时补空行；保存后仍为实际行数）
  const SEQUENCE_DELAY_DEFAULT = 1000; // 顺序发送行默认延时（ms）

  /** 空白触发行 */
  function emptyTriggerRow(id) {
    return { id, enabled: false, hex: false, trigger: '', reply: '', delayMs: 0, comment: '' };
  }

  /** 规整宿主同步来的触发规则（行数/字段钳制，最多 20 行；不补默认行） */
  function normalizeTriggers(input) {
    const rows = Array.isArray(input) ? input.slice(0, TRIGGER_ROW_MAX) : [];
    return rows.map((row, i) => {
      if (!row || typeof row !== 'object') { return emptyTriggerRow(`t${i + 1}`); }
      const delayMs = Math.floor(Number(row.delayMs));
      return {
        id: typeof row.id === 'string' && row.id ? row.id : `t${i + 1}`,
        enabled: row.enabled === true,
        hex: row.hex === true,
        trigger: typeof row.trigger === 'string' ? row.trigger : '',
        reply: typeof row.reply === 'string' ? row.reply : '',
        delayMs: Number.isFinite(delayMs) && delayMs > 0 ? delayMs : 0,
        comment: typeof row.comment === 'string' ? row.comment : '',
      };
    });
  }

  /**
   * @typedef {{ order: number; hex: boolean; data: string; delayMs: number; comment: string }} SequenceRow
   * @typedef {{ id: string; label: string; value: string; hexSend?: boolean }} QuickCommand
   */

  /** 空白顺序发送行（默认延时 1000ms） */
  function emptySequenceRow() {
    return { order: 0, hex: false, data: '', delayMs: SEQUENCE_DELAY_DEFAULT, comment: '' };
  }

  /** 规整宿主同步来的顺序发送行（行数/字段钳制，最多 20 行；不补默认行） */
  function normalizeSequences(input) {
    const rows = Array.isArray(input) ? input.slice(0, SEQUENCE_ROW_MAX) : [];
    return rows.map((row) => {
      if (!row || typeof row !== 'object') { return emptySequenceRow(); }
      const order = Math.floor(Number(row.order));
      const delayMs = Math.floor(Number(row.delayMs));
      return {
        order: Number.isFinite(order) && order > 0 ? Math.min(999, order) : 0,
        hex: row.hex === true,
        data: typeof row.data === 'string' ? row.data : '',
        delayMs: Number.isFinite(delayMs) && delayMs > 0 ? delayMs : 0,
        comment: typeof row.comment === 'string' ? row.comment : '',
      };
    });
  }

  /** @returns {LogStore} */
  function createLogStore() {
    return { texts: [], kinds: [], head: 0, bytes: 0, evicted: 0 };
  }

  /** 清空日志存储（物理存储与累计淘汰计数一起归零） */
  function resetLogStore(log) {
    log.texts = [];
    log.kinds = [];
    log.head = 0;
    log.bytes = 0;
    log.evicted = 0;
  }

  /** 死区过大时压缩数组；逻辑绝对下标由 evicted 承担，不受物理偏移影响 */
  function compactLogStore(log) {
    if (log.head >= log.texts.length) {
      log.texts = [];
      log.kinds = [];
      log.head = 0;
      return;
    }
    if (log.head >= 1024 && log.head * 2 >= log.texts.length) {
      log.texts = log.texts.slice(log.head);
      log.kinds = log.kinds.slice(log.head);
      log.head = 0;
    }
  }

  /** 删除已不存在的监视器对应的桶，释放其日志/配置/终端状态 */
  function pruneRemovedBuckets(nextMonitors) {
    const alive = new Set(nextMonitors.map((m) => m.id));
    for (const id of Object.keys(buckets)) {
      if (alive.has(id)) { continue; }
      resetLogStore(buckets[id].log);
      delete buckets[id];
    }
  }

  function defaultBucket() {
    return {
      log: createLogStore(),
      sendHistory: [],
      sendDraft: '',
      config: null,
      ui: null,
      triggers: [],
      sequences: [],
      quickCommands: [],
      autoSave: { enabled: false, everyLines: 500, directory: '', clearAfterSave: false },
      sequenceRunning: false,
      sequenceLoop: false,
      configDrawerOpen: false,
      advancedOpen: false,
      historyOpen: false,
      qcManageOpen: false,
      panelsSeeded: false,
      connected: false,
      pendingSendAfterConnect: false,
      rxCount: 0,
      txCount: 0,
      statusText: '',
      statusConnected: false,
      statusPort: '',
      statusBaud: 0,
      statusParity: 'none',
      periodic: { enabled: false, intervalMs: 1000 },
      snapshotRequested: false,
      terminal: { liveLine: '', buffer: '', caret: 0, deviceLine: null },
    };
  }

  function bucketFor(id) {
    if (!buckets[id]) { buckets[id] = defaultBucket(); }
    return buckets[id];
  }

  function activeBucket() {
    return bucketFor(activeMonitorId);
  }

  function activeMeta() {
    return monitors.find((m) => m.id === activeMonitorId) || null;
  }

  /** 向当前监视器的扩展侧终端会话发送按键意图 */
  function sendKeyIntent(intent) {
    vscode.postMessage({ type: 'terminalKey', monitorId: activeMonitorId, intent });
  }

  restoreWebviewState();

  // 编辑器面板视图（body.panel-view）：隐藏标签栏、不跟随新建切换（见 applyMonitors）
  window.__isPanelView = document.body.classList.contains('panel-view');

  // 初始静态文案按当前语言刷新（language 消息到达后再次刷新）
  applyStaticI18n();

  bindSerialActions();
  bindLogActions();
  bindAdvancedActions();
  bindSendActions();
  bindQuickCommandActions();
  bindResizeActions();

  function restoreWebviewState() {
    const previousState = vscode.getState();
    if (!previousState) {
      return;
    }

    if (sendInput && previousState.sendText) {
      sendInput.value = previousState.sendText;
    }
    if (optHexSend && previousState.hexSend) {
      optHexSend.checked = true;
    }
    if (optAutoScroll && previousState.autoScroll !== undefined) {
      optAutoScroll.checked = !!previousState.autoScroll;
    }
    if (logSearchInput && previousState.logFilter) {
      logSearchInput.value = previousState.logFilter;
      activeLogFilter = previousState.logFilter.toLowerCase();
    }
    if (previousState.frozenLog) {
      frozenLog = true;
      updateFreezeButton();
    }
    // 抽屉展开状态随 webview 状态持久化：重载/重新挂载后保持用户的选择
    if (previousState.configDrawerOpen) {
      setConfigDrawerOpen(true);
    }
    if (previousState.qcManageOpen && quickCommandEditor) {
      quickCommandEditor.open = true;
    }
    // 高级显示配置面板：仅恢复明确展开过的状态（首次安装/无状态时保持默认关闭）
    setAdvancedPanelOpen(previousState.advancedOpen === true);
    updateSendPlaceholder();
  }

  function saveState() {
    vscode.setState({
      monitorId: activeMonitorId,
      sendText: sendInput?.value || '',
      hexSend: optHexSend?.checked || false,
      autoScroll: optAutoScroll?.checked || false,
      logFilter: logSearchInput?.value || '',
      frozenLog,
      configDrawerOpen: !!configDrawer && !configDrawer.classList.contains('hidden'),
      qcManageOpen: !!quickCommandEditor?.open,
      advancedOpen: !!displayAdvancedPanel && !displayAdvancedPanel.classList.contains('hidden'),
    });
  }

  function bindSerialActions() {
    refreshBtn?.addEventListener('click', () => {
      vscode.postMessage({ type: 'refreshPorts' });
    });

    monitorConnectBtn?.addEventListener('click', handleConnectionToggle);

    configToggleBtn?.addEventListener('click', () => {
      const collapsed = configDrawer?.classList.contains('hidden') ?? false;
      setConfigDrawerOpen(collapsed);
      saveState();
    });

    logArea?.addEventListener('keydown', (event) => {
      const key = event.key;
      if (event.ctrlKey && !event.altKey && !event.metaKey && (key === 'c' || key === 'C')) {
        // 有选中文本时放行系统复制，仅在无选中时向设备发送 ^C 中断
        const selection = document.getSelection();
        if (selection && !selection.isCollapsed) {
          return;
        }
        event.preventDefault();
        sendKeyIntent({ type: 'ctrlC' });
        return;
      }

      if ((event.ctrlKey || event.metaKey) && !event.altKey && (key === 'v' || key === 'V')) {
        // 粘贴到终端输入行：扩展侧读取剪贴板，多行内容按行提交
        event.preventDefault();
        if (event.repeat) { return; } // 长按 Ctrl+V 不重复粘贴
        const now = Date.now();
        if (now - lastPasteEventAt < 300) { return; } // 已由 DOM paste 处理，避免粘贴两次
        lastPasteKeyAt = now;
        vscode.postMessage({ type: 'pasteToTerminal', monitorId: activeMonitorId });
        return;
      }

      if (event.ctrlKey || event.metaKey || event.altKey) {
        return;
      }

      // 终端行编辑状态在扩展侧（TerminalSession），这里只发送按键意图
      if (key === 'Enter') {
        event.preventDefault();
        sendKeyIntent({ type: 'enter' });
        return;
      }

      if (key === 'Tab') {
        event.preventDefault();
        sendKeyIntent({ type: 'tab' });
        return;
      }

      if (key === 'Backspace') {
        event.preventDefault();
        sendKeyIntent({ type: 'backspace' });
        return;
      }

      if (key === 'Delete') {
        event.preventDefault();
        sendKeyIntent({ type: 'delete' });
        return;
      }

      if (key === 'ArrowLeft') {
        event.preventDefault();
        sendKeyIntent({ type: 'move', delta: -1 });
        return;
      }

      if (key === 'ArrowRight') {
        event.preventDefault();
        sendKeyIntent({ type: 'move', delta: 1 });
        return;
      }

      if (key === 'Home') {
        event.preventDefault();
        sendKeyIntent({ type: 'moveTo', position: 'start' });
        return;
      }

      if (key === 'End') {
        event.preventDefault();
        sendKeyIntent({ type: 'moveTo', position: 'end' });
        return;
      }

      if (key === 'ArrowUp' || key === 'ArrowDown') {
        // 历史切换由设备 shell 接管（redraw 同步在扩展侧完成）
        event.preventDefault();
        sendKeyIntent({ type: 'history', direction: key === 'ArrowUp' ? 'up' : 'down' });
        return;
      }

      if (key === 'Escape') {
        event.preventDefault();
        sendKeyIntent({ type: 'escape' });
        return;
      }

      if (key === 'PageUp') {
        event.preventDefault();
        sendKeyIntent({ type: 'passthrough', bytes: '\x1b[5~' });
        return;
      }

      if (key === 'PageDown') {
        event.preventDefault();
        sendKeyIntent({ type: 'passthrough', bytes: '\x1b[6~' });
        return;
      }

      if (key.length === 1) {
        event.preventDefault();
        sendKeyIntent({ type: 'print', ch: key });
        return;
      }
    });

    logArea?.addEventListener('click', () => {
      if (logArea instanceof HTMLElement) {
        logArea.focus();
      }
    });

    // 鼠标/菜单粘贴：键盘 Ctrl+V 已由 keydown 交给宿主剪贴板处理，
    // 同一次按键紧随其后的 DOM paste 事件必须忽略，否则会粘贴两次
    logArea?.addEventListener('paste', (event) => {
      const text = event.clipboardData?.getData('text/plain') ?? '';
      event.preventDefault();
      if (!text || Date.now() - lastPasteKeyAt < 300) { return; }
      lastPasteEventAt = Date.now();
      sendKeyIntent({ type: 'paste', text });
    });

    // 串口配置页下拉框：悬停自动聚焦，聚焦后不展开也能用滚轮切换选项
    function bindHoverWheelSelect(select) {
      if (!select) { return; }
      select.addEventListener('mouseenter', () => {
        select.focus({ preventScroll: true });
      });
      select.addEventListener('wheel', (event) => {
        if (document.activeElement !== select) { return; }
        event.preventDefault();
        const delta = event.deltaY > 0 ? 1 : (event.deltaY < 0 ? -1 : 0);
        const options = select.options;
        if (!delta || !options || options.length === 0) { return; }
        const next = Math.max(0, Math.min(options.length - 1, select.selectedIndex + delta));
        if (next !== select.selectedIndex) {
          select.selectedIndex = next;
          select.dispatchEvent(new Event('change', { bubbles: true }));
        }
      }, { passive: false });
    }

    [portSelect, baudratePresetSelect, databitsSelect, paritySelect, stopbitsSelect, flowControlSelect]
      .forEach((select) => bindHoverWheelSelect(select));

    optPeriodicSend?.addEventListener('change', () => {
      postPeriodicCommand(optPeriodicSend.checked);
      saveState();
      broadcastUiState();
    });

    // Echo 开关：跨视口同步；周期发送运行中同步给宿主（回显由宿主定时器决定）
    optEcho?.addEventListener('change', () => {
      saveState();
      broadcastUiState();
      syncPeriodicSource();
    });

    periodicIntervalInput?.addEventListener('change', () => {
      clampPeriodicInterval();
      // 运行中：宿主按新周期重启定时器；未运行：仅同步数值（宿主保存供各视口初始化）
      postPeriodicCommand(activeBucket().periodic.enabled);
      saveState();
      broadcastUiState();
    });

    // 滚轮微调数值只触发 input（无 change/blur），需 input 级防抖提交才能跨视口同步
    let cycleWheelTimer = null;
    periodicIntervalInput?.addEventListener('input', () => {
      if (cycleWheelTimer) { clearTimeout(cycleWheelTimer); }
      cycleWheelTimer = setTimeout(() => {
        clampPeriodicInterval();
        postPeriodicCommand(activeBucket().periodic.enabled);
        broadcastUiState();
      }, 250);
    });

    // Cycle / Wrap 数值输入框：光标悬停自动聚焦（无需先点击）
    [periodicIntervalInput, rxIdleWrapInput].forEach((input) => {
      input?.addEventListener('mouseenter', () => {
        input.focus({ preventScroll: true });
      });
    });

    function applyBaudPreset(value) {
      if (baudrateInput) {
        baudrateInput.value = value;
      }
      if (baudratePresetSelect) {
        baudratePresetSelect.value = value;
      }
      persistCurrentConfigDraft();
      updateMonitorConfigChips();
      broadcastUiState();
    }

    baudratePresetSelect?.addEventListener('change', () => {
      if (!baudratePresetSelect.value) {
        // Custom：聚焦保持在当前下拉框（滚轮选择后不打断），不转移到自定义输入框
        return;
      }
      applyBaudPreset(baudratePresetSelect.value);
    });

    // 自定义波特率输入框：滚轮调整并吸附到 100 的倍数（与 Cycle 的步进逻辑一致，
    // 个位/十位非 0 时滚动会归零），悬停即可、无需先点击聚焦
    baudrateInput?.addEventListener('wheel', (event) => {
      event.preventDefault();
      const step = 100;
      const current = parseInt(baudrateInput.value, 10) || 115200;
      let next;
      if (event.deltaY > 0) {
        next = Math.floor(current / step) * step + step; // 下一个 100 的倍数
      } else if (event.deltaY < 0) {
        next = Math.ceil(current / step) * step - step;  // 上一个 100 的倍数
      } else {
        return;
      }
      baudrateInput.value = String(Math.max(1, Math.min(4000000, next)));
      baudrateInput.dispatchEvent(new Event('change', { bubbles: true }));
    }, { passive: false });

    /** 显示选项变更：写入当前监视器配置并上送（扩展会广播同步所有视口） */
    function syncDisplayConfig(partial) {
      const bucket = activeBucket();
      bucket.config = { ...(bucket.config || collectCurrentConfig()), ...partial };
    }

    optTimestamp?.addEventListener('change', () => {
      syncDisplayConfig({ showTimestamp: optTimestamp.checked });
      vscode.postMessage({ type: 'updateSettings', monitorId: activeMonitorId, showTimestamp: optTimestamp.checked });
      broadcastUiState();
    });
    optHex?.addEventListener('change', () => {
      syncDisplayConfig({ hexMode: optHex.checked });
      vscode.postMessage({ type: 'updateSettings', monitorId: activeMonitorId, hexMode: optHex.checked });
      broadcastUiState();
    });
    lineEndingSelect?.addEventListener('change', () => {
      syncDisplayConfig({ lineEnding: lineEndingSelect.value });
      vscode.postMessage({ type: 'updateSettings', monitorId: activeMonitorId, lineEnding: lineEndingSelect.value });
      broadcastUiState();
    });
    encodingSelect?.addEventListener('change', () => {
      syncDisplayConfig({ encoding: encodingSelect.value });
      vscode.postMessage({ type: 'updateSettings', monitorId: activeMonitorId, encoding: encodingSelect.value });
      broadcastUiState();
    });

    rxIdleWrapInput?.addEventListener('change', () => {
      const value = Math.max(1, Math.min(60000, parseInt(rxIdleWrapInput.value, 10) || 20));
      rxIdleWrapInput.value = String(value);
      syncDisplayConfig({ rxIdleWrapMs: value });
      vscode.postMessage({ type: 'updateSettings', monitorId: activeMonitorId, rxIdleWrapMs: value });
      broadcastUiState();
    });

    // 滚轮微调数值只触发 input（无 change/blur），需 input 级防抖提交才能跨视口同步
    let wrapWheelTimer = null;
    rxIdleWrapInput?.addEventListener('input', () => {
      if (wrapWheelTimer) { clearTimeout(wrapWheelTimer); }
      wrapWheelTimer = setTimeout(() => {
        const value = Math.max(1, Math.min(60000, parseInt(rxIdleWrapInput.value, 10) || 20));
        if (String(value) !== rxIdleWrapInput.value) { rxIdleWrapInput.value = String(value); }
        syncDisplayConfig({ rxIdleWrapMs: value });
        vscode.postMessage({ type: 'updateSettings', monitorId: activeMonitorId, rxIdleWrapMs: value });
        broadcastUiState();
      }, 250);
    });

    [
      portSelect,
      baudrateInput,
      databitsSelect,
      paritySelect,
      stopbitsSelect,
      flowControlSelect,
    ].forEach((element) => {
      element?.addEventListener('change', () => {
        // 用户手选后不再用"恢复的待选端口"覆盖，否则下次刷新会跳回旧设备
        pendingPort = '';
        // 选了别的端口后，"设备已不在"的失效项（下拉刷新前可能残留很久）就地清掉
        if (portSelect) {
          const selected = portSelect.selectedOptions && portSelect.selectedOptions[0];
          portSelect.querySelectorAll('option[data-port-missing="1"]').forEach((option) => {
            if (option !== selected) { option.remove(); }
          });
        }
        syncBaudratePreset();
        persistCurrentConfigDraft();
        updateMonitorConfigChips();
        broadcastUiState();
      });
    });
  }

  /** 未连接时用 chip 显示待连接参数；已连接时信息改由状态文字显示（端口 @ 波特率 校验） */
  function updateMonitorConfigChips() {
    const bucket = activeBucket();
    if (bucket.connected) {
      monitorPortChip?.classList.add('hidden');
      monitorBaudChip?.classList.add('hidden');
      monitorParityChip?.classList.add('hidden');
      return;
    }

    const port = portSelect?.value || '';
    const baud = baudrateInput?.value || '115200';
    if (monitorPortChip) {
      if (port) {
        monitorPortChip.textContent = port;
        monitorPortChip.classList.remove('hidden');
      } else {
        monitorPortChip.classList.add('hidden');
      }
    }
    if (monitorBaudChip) {
      monitorBaudChip.textContent = baud;
      monitorBaudChip.classList.toggle('hidden', !port);
    }
    if (monitorParityChip) {
      const parity = paritySelect?.value || 'none';
      monitorParityChip.textContent = PARITY_LABELS[parity] ?? PARITY_LABELS.none;
      monitorParityChip.classList.toggle('hidden', !port);
    }
  }

  /**
   * 状态文字：已连接显示 `端口 @ 波特率 校验`；未连接不显示文字，
   * 仅保留状态点（灰色圆点）表示断开。
   */
  function applyStatusText(text) {
    if (!statusText) { return; }
    statusText.textContent = text;
    statusText.classList.toggle('hidden', !text);
  }

  /** 展开/收起串口配置抽屉（按钮、默认状态恢复、可选的连接后自动收起共用） */
  function setConfigDrawerOpen(open) {
    if (!configDrawer) { return; }
    configDrawer.classList.toggle('hidden', !open);
    // aria-expanded 驱动 .config-toggle-icon 的 ▸/▾ 两态（纯 CSS）
    configToggleBtn?.setAttribute('aria-expanded', open ? 'true' : 'false');
    if (activeMonitorId) { activeBucket().configDrawerOpen = open; }
  }

  /** 展开/收起高级显示配置面板（Encoding / 触发发送 / 顺序发送），展开时按当前监视器重建行 */
  function setAdvancedPanelOpen(open) {
    if (!displayAdvancedPanel) { return; }
    displayAdvancedPanel.classList.toggle('hidden', !open);
    advancedDisplayBtn?.setAttribute('aria-expanded', open ? 'true' : 'false');
    if (activeMonitorId) { activeBucket().advancedOpen = open; }
    const chevron = advancedDisplayBtn?.querySelector('.advanced-chevron');
    if (chevron) {
      chevron.classList.toggle('codicon-chevron-up', open);
      chevron.classList.toggle('codicon-chevron-down', !open);
    }
    if (open) {
      renderTriggerList();
      renderSequenceList();
      renderAutoSaveSection();
    }
  }

  // ---- 触发模式发送（接收行包含触发内容 → 延时回复；10 行，每行独立生效/延时/HEX）----
  let triggerSaveTimer = null;
  /** 触发行有用户编辑未落盘。flush 只冲刷"脏"内容：行 DOM 只在面板展开时重建，
   * 目标监视器面板收起的切换不重渲染，DOM 可能仍是上一监视器的行——按内容差异
   * 保存会把上一监视器的行写进当前桶（串台）并毁掉当前桶的行（丢失）。
   * （声明已移至文件顶部：见 triggerEditDirty 注释——TDZ） */
  function triggerRowPlaceholders(hex) {
    return hex
      ? { trigger: t('triggerMatchHexPh'), reply: t('triggerReplyHexPh') }
      : { trigger: t('triggerMatchPh'), reply: t('triggerReplyPh') };
  }

  function applyTriggerRowPlaceholders(rowEl) {
    const hex = rowEl.querySelector('.trigger-hex')?.checked ?? false;
    const placeholders = triggerRowPlaceholders(hex);
    const matchInput = rowEl.querySelector('.trigger-match');
    const replyInput = rowEl.querySelector('.trigger-reply');
    if (matchInput) { matchInput.placeholder = placeholders.trigger; }
    if (replyInput) { replyInput.placeholder = placeholders.reply; }
  }

  /** 按当前监视器的触发规则重建编辑界面；不足 TRIGGER_ROW_MIN 行时补空行（焦点在行内时由调用方避免重建） */
  function renderTriggerList() {
    if (!triggerList) { return; }
    triggerEditDirty = false; // 重建后 DOM 与桶同步，无未落盘编辑
    const saved = activeBucket().triggers;
    const rows = saved.length >= TRIGGER_ROW_MIN
      ? saved
      : [...saved, ...Array.from({ length: TRIGGER_ROW_MIN - saved.length }, (_, i) => emptyTriggerRow(`t${saved.length + i + 1}`))];
    triggerList.innerHTML = '';
    rows.forEach((rule, index) => {
      const rowEl = document.createElement('div');
      rowEl.className = 'trigger-row' + (rule.enabled ? ' trigger-row-enabled' : '');
      rowEl.dataset.triggerIndex = String(index);

      const enabledLabel = document.createElement('label');
      enabledLabel.className = 'option-item trigger-flag';
      enabledLabel.title = t('triggerEnabledTip');
      const enabledInput = document.createElement('input');
      enabledInput.type = 'checkbox';
      enabledInput.className = 'trigger-enabled';
      enabledInput.checked = rule.enabled;
      enabledInput.addEventListener('change', () => {
        rowEl.classList.toggle('trigger-row-enabled', enabledInput.checked);
        scheduleTriggerSave();
      });
      enabledLabel.appendChild(enabledInput);
      rowEl.appendChild(enabledLabel);

      const hexLabel = document.createElement('label');
      hexLabel.className = 'option-item trigger-flag';
      hexLabel.title = t('triggerHexTip');
      const hexInput = document.createElement('input');
      hexInput.type = 'checkbox';
      hexInput.className = 'trigger-hex';
      hexInput.checked = rule.hex;
      hexInput.addEventListener('change', () => {
        applyTriggerRowPlaceholders(rowEl);
        scheduleTriggerSave();
      });
      const hexText = document.createElement('span');
      hexText.textContent = t('triggerHexLabel');
      hexLabel.appendChild(hexInput);
      hexLabel.appendChild(hexText);
      rowEl.appendChild(hexLabel);

      const matchInput = document.createElement('input');
      matchInput.type = 'text';
      matchInput.className = 'trigger-input trigger-match';
      matchInput.value = rule.trigger;
      matchInput.title = t('triggerMatchTip');
      matchInput.addEventListener('input', scheduleTriggerSave);
      rowEl.appendChild(matchInput);

      const arrow = document.createElement('span');
      arrow.className = 'trigger-arrow';
      arrow.textContent = '\u2192';
      rowEl.appendChild(arrow);

      const replyInput = document.createElement('input');
      replyInput.type = 'text';
      replyInput.className = 'trigger-input trigger-reply';
      replyInput.value = rule.reply;
      replyInput.title = t('triggerReplyTip');
      replyInput.addEventListener('input', scheduleTriggerSave);
      rowEl.appendChild(replyInput);

      const delayInput = document.createElement('input');
      delayInput.type = 'number';
      delayInput.className = 'trigger-delay periodic-interval-input';
      delayInput.min = '0';
      delayInput.step = '1';
      delayInput.value = String(rule.delayMs || 0);
      delayInput.title = t('triggerDelayTip');
      bindDelayWheel(delayInput, { min: 0, max: 600000, step: 10 });
      delayInput.addEventListener('input', scheduleTriggerSave);
      rowEl.appendChild(delayInput);

      const ms = document.createElement('span');
      ms.className = 'trigger-unit';
      ms.textContent = 'ms';
      rowEl.appendChild(ms);

      const commentInput = document.createElement('input');
      commentInput.type = 'text';
      commentInput.className = 'trigger-input row-comment';
      commentInput.value = rule.comment || '';
      commentInput.placeholder = t('commentPh');
      commentInput.title = t('commentPh');
      commentInput.addEventListener('input', scheduleTriggerSave);
      rowEl.appendChild(commentInput);

      const deleteBtn = document.createElement('button');
      deleteBtn.type = 'button';
      deleteBtn.className = 'trigger-row-delete';
      deleteBtn.textContent = '\u00d7';
      deleteBtn.title = t('triggerDeleteTip');
      deleteBtn.addEventListener('click', () => { deleteTriggerRow(index); });
      rowEl.appendChild(deleteBtn);

      applyTriggerRowPlaceholders(rowEl);
      triggerList.appendChild(rowEl);
    });
  }

  /** 按当前 DOM 行收集触发规则（行数以 DOM 为准，含补足的空行） */
  function collectTriggersFromDom() {
    const rowEls = triggerList ? Array.from(triggerList.querySelectorAll('.trigger-row')) : [];
    return rowEls.map((rowEl, index) => {
      const delayMs = parseInt(rowEl.querySelector('.trigger-delay')?.value || '0', 10) || 0;
      return {
        id: `t${index + 1}`,
        enabled: rowEl.querySelector('.trigger-enabled')?.checked ?? false,
        hex: rowEl.querySelector('.trigger-hex')?.checked ?? false,
        trigger: rowEl.querySelector('.trigger-match')?.value ?? '',
        reply: rowEl.querySelector('.trigger-reply')?.value ?? '',
        delayMs: Math.max(0, Math.min(600000, delayMs)),
        comment: rowEl.querySelector('.row-comment')?.value ?? '',
      };
    });
  }

  /** 编辑防抖上送：收集 DOM 行 → 入桶 → saveTriggers（扩展持久化并广播）。
   * 调度时捕获 monitorId：fire 时若已切换监视器，switchMonitor 的 flush 已保存，
   * 且 DOM 已重渲染为其他监视器的行——此时丢弃，防止把 A 的行写进当前监视器 */
  function scheduleTriggerSave() {
    const monitorId = activeMonitorId;
    triggerEditDirty = true;
    if (triggerSaveTimer) { clearTimeout(triggerSaveTimer); }
    triggerSaveTimer = setTimeout(() => {
      triggerSaveTimer = null;
      if (activeMonitorId !== monitorId) { triggerEditDirty = false; return; }
      const bucket = bucketFor(monitorId);
      bucket.triggers = collectTriggersFromDom();
      vscode.postMessage({ type: 'saveTriggers', monitorId, triggers: bucket.triggers });
      triggerEditDirty = false;
    }, 300);
  }

  /** 切换监视器/面板重建前冲刷未落盘的触发编辑（防抖窗口内的输入不丢失）。
   * 仅冲刷用户编辑过的"脏"内容（见 triggerEditDirty 注释） */
  function flushTriggerEdits() {
    if (triggerSaveTimer) {
      clearTimeout(triggerSaveTimer);
      triggerSaveTimer = null;
    }
    if (!triggerEditDirty) { return; }
    if (!triggerList || triggerList.children.length === 0) { triggerEditDirty = false; return; }
    const bucket = activeBucket();
    const collected = collectTriggersFromDom();
    triggerEditDirty = false;
    if (JSON.stringify(collected) !== JSON.stringify(bucket.triggers)) {
      bucket.triggers = collected;
      vscode.postMessage({ type: 'saveTriggers', monitorId: activeMonitorId, triggers: collected });
    }
  }

  /** 结构性操作（增删行）共用：冲刷防抖 → 修改 → 重建 → 立即上送 */
  function mutateTriggerRows(mutate) {
    if (!triggerList) { return; }
    flushTriggerEdits();
    const bucket = activeBucket();
    // DOM 是当前工作集（可能多于已保存行数）：以 DOM 为准修改
    const rows = triggerList.children.length > 0 ? collectTriggersFromDom() : bucket.triggers.slice();
    const next = mutate(rows.slice());
    if (JSON.stringify(next) === JSON.stringify(bucket.triggers) && triggerList.children.length === next.length) {
      return;
    }
    bucket.triggers = next;
    renderTriggerList();
    vscode.postMessage({ type: 'saveTriggers', monitorId: activeMonitorId, triggers: next });
  }

  /** 新增一行（最多 20 行） */
  function addTriggerRow() {
    mutateTriggerRows((rows) => {
      if (rows.length >= TRIGGER_ROW_MAX) { return rows; }
      rows.push(emptyTriggerRow(`t${rows.length + 1}`));
      return rows;
    });
  }

  /** 删除指定行；行数不足 TRIGGER_ROW_MIN 时保留空行展示 */
  function deleteTriggerRow(index) {
    mutateTriggerRows((rows) => {
      rows.splice(index, 1);
      return rows;
    });
  }

  /** 全删：清空全部触发行（重建后按默认 3 空行展示） */
  function clearTriggerRows() {
    mutateTriggerRows(() => []);
  }

  // ---- 顺序发送（按顺序号升序逐行发送，行间延时；0 = 不参与顺序，仅单击发送）----
  let sequenceSaveTimer = null;
  /** 顺序行脏标记（声明已移至文件顶部，见 triggerEditDirty 注释——TDZ） */

  /** 按当前监视器的顺序发送行重建编辑界面；不足 SEQUENCE_ROW_MIN 行时补空行 */
  function renderSequenceList() {
    if (!sequenceList) { return; }
    sequenceEditDirty = false; // 重建后 DOM 与桶同步，无未落盘编辑
    const saved = activeBucket().sequences;
    const rows = saved.length >= SEQUENCE_ROW_MIN
      ? saved
      : [...saved, ...Array.from({ length: SEQUENCE_ROW_MIN - saved.length }, () => emptySequenceRow())];
    sequenceList.innerHTML = '';
    rows.forEach((row, index) => {
      const rowEl = document.createElement('div');
      // 顺序 0 = 不参与顺序发送：行灰显；非 0 = 激活（触发行用 trigger-row-enabled，顺序行用 seq-row-active）
      rowEl.className = 'trigger-row seq-row' + (row.order > 0 ? ' seq-row-active' : '');
      rowEl.dataset.sequenceIndex = String(index);

      const orderInput = document.createElement('input');
      orderInput.type = 'number';
      orderInput.className = 'trigger-input seq-order';
      orderInput.min = '0';
      orderInput.max = '999';
      orderInput.step = '1';
      orderInput.value = String(row.order || 0);
      orderInput.title = t('seqOrderTip');
      orderInput.addEventListener('change', () => {
        // 顺序号变化：立即保存并按"非 0 在前升序"重排展示
        clampSequenceOrder(orderInput);
        saveSequenceRows();
        renderSequenceList();
      });
      rowEl.appendChild(orderInput);

      const hexLabel = document.createElement('label');
      hexLabel.className = 'option-item trigger-flag';
      hexLabel.title = t('triggerHexTip');
      const hexInput = document.createElement('input');
      hexInput.type = 'checkbox';
      hexInput.className = 'seq-hex';
      hexInput.checked = row.hex;
      hexInput.addEventListener('change', () => {
        applySequenceRowPlaceholders(rowEl);
        scheduleSequenceSave();
      });
      const hexText = document.createElement('span');
      hexText.textContent = t('qcHex');
      hexLabel.appendChild(hexInput);
      hexLabel.appendChild(hexText);
      rowEl.appendChild(hexLabel);

      const dataInput = document.createElement('input');
      dataInput.type = 'text';
      dataInput.className = 'trigger-input trigger-match seq-data';
      dataInput.value = row.data;
      dataInput.title = t('seqDataTip');
      dataInput.addEventListener('input', scheduleSequenceSave);
      rowEl.appendChild(dataInput);

      const delayInput = document.createElement('input');
      delayInput.type = 'number';
      delayInput.className = 'trigger-delay periodic-interval-input';
      delayInput.min = '0';
      delayInput.step = '1';
      delayInput.value = String(row.delayMs || SEQUENCE_DELAY_DEFAULT);
      delayInput.title = t('seqDelayTip');
      bindDelayWheel(delayInput, { min: 0, max: 600000, step: 10 });
      delayInput.addEventListener('input', scheduleSequenceSave);
      rowEl.appendChild(delayInput);

      const ms = document.createElement('span');
      ms.className = 'trigger-unit';
      ms.textContent = 'ms';
      rowEl.appendChild(ms);

      const sendBtn = document.createElement('button');
      sendBtn.type = 'button';
      sendBtn.className = 'btn-secondary btn-compact seq-send';
      sendBtn.textContent = t('send');
      sendBtn.title = t('seqSendTip');
      sendBtn.addEventListener('click', () => {
        flushSequenceEdits();
        const data = dataInput.value;
        if (!data.trim()) { return; }
        vscode.postMessage({ type: 'sendSequenceRow', monitorId: activeMonitorId, data, hex: hexInput.checked });
      });
      rowEl.appendChild(sendBtn);

      const commentInput = document.createElement('input');
      commentInput.type = 'text';
      commentInput.className = 'trigger-input row-comment';
      commentInput.value = row.comment || '';
      commentInput.placeholder = t('commentPh');
      commentInput.title = t('commentPh');
      commentInput.addEventListener('input', scheduleSequenceSave);
      rowEl.appendChild(commentInput);

      const deleteBtn = document.createElement('button');
      deleteBtn.type = 'button';
      deleteBtn.className = 'trigger-row-delete';
      deleteBtn.textContent = '\u00d7';
      deleteBtn.title = t('triggerDeleteTip');
      deleteBtn.addEventListener('click', () => { deleteSequenceRow(index); });
      rowEl.appendChild(deleteBtn);

      applySequenceRowPlaceholders(rowEl);
      sequenceList.appendChild(rowEl);
    });
  }

  function clampSequenceOrder(input) {
    const value = Math.max(0, Math.min(999, parseInt(input.value, 10) || 0));
    input.value = String(value);
  }

  function applySequenceRowPlaceholders(rowEl) {
    const hex = rowEl.querySelector('.seq-hex')?.checked ?? false;
    const dataInput = rowEl.querySelector('.seq-data');
    if (dataInput) {
      dataInput.placeholder = hex ? t('seqDataHexPh') : t('seqDataPh');
    }
  }

  /** 按当前 DOM 行收集顺序发送行：顺序号非 0 的行排在前（升序），0 的行保持原位在后 */
  function collectSequenceRowsFromDom() {
    const rowEls = sequenceList ? Array.from(sequenceList.querySelectorAll('.trigger-row')) : [];
    const rows = rowEls.map((rowEl) => {
      const order = Math.max(0, Math.min(999, parseInt(rowEl.querySelector('.seq-order')?.value || '0', 10) || 0));
      const delayMs = Math.max(
        0,
        Math.min(600000, parseInt(rowEl.querySelector('.trigger-delay')?.value || String(SEQUENCE_DELAY_DEFAULT), 10) || 0),
      );
      return {
        order,
        hex: rowEl.querySelector('.seq-hex')?.checked ?? false,
        data: rowEl.querySelector('.seq-data')?.value ?? '',
        delayMs,
        comment: rowEl.querySelector('.row-comment')?.value ?? '',
      };
    });
    // 顺序号非 0 的行"放在最前面"（按序号升序，同号保持录入顺序），0 的行保持原位
    return [
      ...rows.filter((row) => row.order > 0).sort((a, b) => a.order - b.order),
      ...rows.filter((row) => row.order === 0),
    ];
  }

  /** 编辑防抖上送（调度时捕获 monitorId；已切换监视器则丢弃——flush 已保存，防串桶） */
  function scheduleSequenceSave() {
    const monitorId = activeMonitorId;
    sequenceEditDirty = true;
    if (sequenceSaveTimer) { clearTimeout(sequenceSaveTimer); }
    sequenceSaveTimer = setTimeout(() => {
      sequenceSaveTimer = null;
      if (activeMonitorId !== monitorId) { sequenceEditDirty = false; return; }
      saveSequenceRows();
    }, 300);
  }

  /** 立即收集并保存当前顺序发送行 */
  function saveSequenceRows() {
    const bucket = activeBucket();
    bucket.sequences = collectSequenceRowsFromDom();
    vscode.postMessage({ type: 'saveSequences', monitorId: activeMonitorId, sequences: bucket.sequences });
    sequenceEditDirty = false;
  }

  /** 切换监视器/面板重建前冲刷未落盘的顺序编辑。
   * 仅冲刷用户编辑过的"脏"内容（与 flushTriggerEdits 同理：面板收起时 DOM
   * 可能仍是上一监视器的行，非脏则跳过，防止串台/丢行） */
  function flushSequenceEdits() {
    if (sequenceSaveTimer) {
      clearTimeout(sequenceSaveTimer);
      sequenceSaveTimer = null;
    }
    if (!sequenceEditDirty) { return; }
    if (!sequenceList || sequenceList.children.length === 0) { sequenceEditDirty = false; return; }
    const bucket = activeBucket();
    const collected = collectSequenceRowsFromDom();
    sequenceEditDirty = false;
    if (JSON.stringify(collected) !== JSON.stringify(bucket.sequences)) {
      bucket.sequences = collected;
      vscode.postMessage({ type: 'saveSequences', monitorId: activeMonitorId, sequences: collected });
    }
  }

  /** 结构性操作（增删行）共用：冲刷防抖 → 修改 → 重建 → 立即上送 */
  function mutateSequenceRows(mutate) {
    if (!sequenceList) { return; }
    flushSequenceEdits();
    const bucket = activeBucket();
    const rows = sequenceList.children.length > 0 ? collectSequenceRowsFromDom() : bucket.sequences.slice();
    const next = mutate(rows.slice());
    bucket.sequences = next;
    renderSequenceList();
    vscode.postMessage({ type: 'saveSequences', monitorId: activeMonitorId, sequences: next });
  }

  /** 新增一行（最多 20 行） */
  function addSequenceRow() {
    mutateSequenceRows((rows) => {
      if (rows.length >= SEQUENCE_ROW_MAX) { return rows; }
      rows.push(emptySequenceRow());
      return rows;
    });
  }

  /** 删除指定行；行数不足 SEQUENCE_ROW_MIN 时保留空行展示 */
  function deleteSequenceRow(index) {
    mutateSequenceRows((rows) => {
      rows.splice(index, 1);
      return rows;
    });
  }

  /** 全删：清空全部顺序发送行（重建后按默认 3 空行展示） */
  function clearSequenceRows() {
    mutateSequenceRows(() => []);
  }

  // ---- 自动保存日志（每监视器配置；收集/写文件在宿主侧）----

  /** 按当前监视器配置渲染自动保存区（高级面板展开时调用；输入中不覆盖行数框） */
  function renderAutoSaveSection() {
    if (!autoSaveEnabledInput) { return; }
    const cfg = activeBucket().autoSave;
    autoSaveEnabledInput.checked = cfg.enabled;
    autoSaveClearInput.checked = cfg.clearAfterSave;
    if (document.activeElement !== autoSaveEveryInput) {
      autoSaveEveryInput.value = String(cfg.everyLines || 500);
    }
    if (document.activeElement !== autoSaveDirInput) {
      autoSaveDirInput.value = cfg.directory || '';
    }
  }

  /** 从 DOM 收集并上送当前监视器的自动保存配置 */
  function collectAutoSaveConfig() {
    if (!autoSaveEnabledInput || !activeMonitorId) { return; }
    const everyLines = Math.max(1, Math.min(100000, parseInt(autoSaveEveryInput.value, 10) || 500));
    const cfg = {
      enabled: autoSaveEnabledInput.checked,
      everyLines,
      directory: (autoSaveDirInput?.value || '').trim(),
      clearAfterSave: autoSaveClearInput?.checked ?? false,
    };
    activeBucket().autoSave = cfg;
    vscode.postMessage({ type: 'saveAutoSaveConfig', monitorId: activeMonitorId, config: cfg });
  }

  function bindAutoSaveActions() {
    autoSaveEnabledInput?.addEventListener('change', collectAutoSaveConfig);
    autoSaveClearInput?.addEventListener('change', collectAutoSaveConfig);
    autoSaveEveryInput?.addEventListener('change', collectAutoSaveConfig);
    autoSaveBrowseBtn?.addEventListener('click', () => {
      if (!activeMonitorId) { return; }
      // 先落盘当前表单（浏览对话框期间表单值有效），再请求宿主弹出文件夹选择
      collectAutoSaveConfig();
      vscode.postMessage({ type: 'chooseAutoSaveDir', monitorId: activeMonitorId });
    });
  }

  /** 运行/停止按钮文字与配色随运行状态（语言切换时同样经此刷新） */
  function updateSequenceRunButton() {
    if (!sequenceRunBtn) { return; }
    const running = !!activeBucket().sequenceRunning;
    sequenceRunBtn.textContent = running ? t('sequenceStop') : t('sequenceRun');
    sequenceRunBtn.classList.toggle('btn-run-active', running);
    sequenceRunBtn.classList.remove('btn-danger');
    sequenceRunBtn.classList.toggle('btn-secondary', !running);
  }

  /**
   * 循环勾选与运行状态联动：
   * - 运行中取消勾选 → 立即停止（松开运行键）
   * - 运行中勾选 → 下一轮起循环生效（运行中的序列记录 loop，本轮照常走完）
   * - 勾选状态持久在桶中，切换监视器/语言时随桶恢复
   */
  function syncSequenceLoopUi() {
    if (sequenceCycleInput) { sequenceCycleInput.checked = !!activeBucket().sequenceLoop; }
    updateSequenceRunButton();
  }

  function bindAdvancedActions() {
    bindAutoSaveActions();
    advancedDisplayBtn?.addEventListener('click', () => {
      const open = displayAdvancedPanel?.classList.contains('hidden') ?? false;
      setAdvancedPanelOpen(open);
      saveState();
    });
    document.getElementById('btn-trigger-add')?.addEventListener('click', () => {
      addTriggerRow();
    });
    document.getElementById('btn-trigger-clear')?.addEventListener('click', () => {
      clearTriggerRows();
    });
    document.getElementById('btn-sequence-add')?.addEventListener('click', () => {
      addSequenceRow();
    });
    document.getElementById('btn-sequence-clear')?.addEventListener('click', () => {
      clearSequenceRows();
    });
    sequenceCycleInput?.addEventListener('change', () => {
      activeBucket().sequenceLoop = sequenceCycleInput.checked;
      // 取消勾选时若正在运行：立即停止（运行键联动松开）
      if (!sequenceCycleInput.checked && activeBucket().sequenceRunning) {
        vscode.postMessage({ type: 'runSequence', monitorId: activeMonitorId, run: false });
        return; // sequenceState 广播回来后统一刷新按钮
      }
      updateSequenceRunButton();
    });
    sequenceRunBtn?.addEventListener('click', () => {
      flushSequenceEdits();
      const running = !!activeBucket().sequenceRunning;
      vscode.postMessage({
        type: 'runSequence',
        monitorId: activeMonitorId,
        run: !running,
        loop: sequenceCycleInput?.checked ?? false,
      });
    });
  }

  function bindLogActions() {
    logSearchInput?.addEventListener('input', () => {
      activeLogFilter = (logSearchInput.value || '').trim().toLowerCase();
      renderLogArea();
      saveState();
      broadcastUiState();
    });

    optAutoScroll?.addEventListener('change', () => {
      if (optAutoScroll.checked && !frozenLog) {
        scrollLogToBottom();
      }
      saveState();
      broadcastUiState();
    });

    freezeBtn?.addEventListener('click', () => {
      frozenLog = !frozenLog;
      updateFreezeButton();
      if (!frozenLog) {
        renderLogArea(true); // 解冻：强制刷新，补上冻结期间累积的日志
      }
      saveState();
      broadcastUiState();
    });

    clearBtn?.addEventListener('click', () => {
      vscode.postMessage({ type: 'clearLog', monitorId: activeMonitorId });
      const bucket = bucketFor(activeMonitorId);
      resetLogStore(bucket.log);
      // 无换行的 RX（文本模式下收到的 HEX 数据）停留在实时行，清屏时一并清掉
      bucket.terminal = { liveLine: '', buffer: '', caret: 0, deviceLine: null };
      renderLogArea(true);
    });

    copyLogBtn?.addEventListener('click', async () => {
      await copyLogText(getAllLogText());
    });
    copyLogMoreBtn?.addEventListener('click', () => {
      toggleCopyLogMenu();
    });
    copyAllBtn?.addEventListener('click', async () => {
      toggleCopyLogMenu(false);
      await copyLogText(getAllLogText());
    });
    copyVisibleBtn?.addEventListener('click', async () => {
      toggleCopyLogMenu(false);
      await copyLogText(getVisibleLogText());
    });
    copyRawHexBtn?.addEventListener('click', () => {
      toggleCopyLogMenu(false);
      // 原始字节在宿主侧（manager hex 环形缓冲）：复制动作由扩展宿主完成
      vscode.postMessage({ type: 'copyRawHex', monitorId: activeMonitorId });
    });

    saveLogBtn?.addEventListener('click', () => {
      // 主键：保存全部日志数据（monitorId 用于默认文件名与文件头部的串口信息）
      vscode.postMessage({
        type: 'saveLogToFile',
        monitorId: activeMonitorId,
        lines: getAllLogTexts().map((text) => text.trimEnd()),
      });
    });
    saveLogMoreBtn?.addEventListener('click', () => {
      toggleSaveLogMenu();
    });
    saveAllBtn?.addEventListener('click', () => {
      toggleSaveLogMenu(false);
      saveLogBtn?.click();
    });
    saveVisibleBtn?.addEventListener('click', () => {
      toggleSaveLogMenu(false);
      // 日志区当前渲染的内容（受渲染行数上限/搜索过滤影响）
      vscode.postMessage({
        type: 'saveLogToFile',
        monitorId: activeMonitorId,
        lines: getVisibleLogTexts().map((text) => text.trimEnd()),
      });
    });
    saveRawHexBtn?.addEventListener('click', () => {
      toggleSaveLogMenu(false);
      // 原始字节在宿主侧：保存动作（含文件对话框）由扩展宿主完成
      vscode.postMessage({ type: 'saveRawHexToFile', monitorId: activeMonitorId });
    });
    document.addEventListener('click', (event) => {
      // 菜单外部点击收起（按钮自身点击由 toggle 处理）
      const target = /** @type {Node} */ (event.target);
      if (copyLogMenu && !copyLogMenu.classList.contains('hidden')
        && !copyLogMenu.contains(target) && !copyLogMoreBtn?.contains(target)) {
        toggleCopyLogMenu(false);
      }
      if (saveLogMenu && !saveLogMenu.classList.contains('hidden')
        && !saveLogMenu.contains(target) && !saveLogMoreBtn?.contains(target)) {
        toggleSaveLogMenu(false);
      }
    });
  }

  function bindSendActions() {
    optHexSend?.addEventListener('change', () => {
      updateSendPlaceholder();
      saveState();
      broadcastUiState();
      syncPeriodicSource();
    });

    sendBtn?.addEventListener('click', () => {
      doSend();
    });

    sendInput?.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
        event.preventDefault();
        doSend();
      }
    });

    // 发送框草稿：防抖广播到其它视口；周期发送运行中同步更新宿主的发送文本
    let sendDraftTimer = null;
    sendInput?.addEventListener('input', () => {
      saveState();
      if (sendDraftTimer) { clearTimeout(sendDraftTimer); }
      sendDraftTimer = setTimeout(() => {
        broadcastUiState();
        syncPeriodicSource();
      }, 300);
    });

    historyToggle?.addEventListener('click', () => {
      setHistoryOpen(!historyDropdown?.classList.contains('open'));
    });

    document.addEventListener('click', (event) => {
      if (historyDropdown && !historyDropdown.contains(/** @type {Node} */ (event.target))) {
        setHistoryOpen(false);
      }
    });
  }

  /** 历史下拉开合：同时切换发送区类名，让菜单能越过发送区上边界（不被日志区遮挡） */
  function setHistoryOpen(open) {
    historyDropdown?.classList.toggle('open', open);
    sendSection?.classList.toggle('history-open', open);
    if (activeMonitorId) { activeBucket().historyOpen = open; }
  }

  function bindQuickCommandActions() {
    quickCommandSaveBtn?.addEventListener('click', () => {
      const label = (quickCommandLabelInput?.value || '').trim();
      const value = quickCommandValueInput?.value || '';

      if (!label || !value.trim()) {
        return;
      }

      const command = {
        id: editingQuickCommandId || createId('cmd'),
        label,
        value,
        hexSend: !!quickCommandHexInput?.checked,
      };

      const list = activeQuickCommands();
      const existingIndex = list.findIndex((item) => item.id === command.id);
      const next = list.slice();
      if (existingIndex !== -1) {
        next.splice(existingIndex, 1, command);
      } else {
        next.unshift(command);
      }
      setActiveQuickCommands(next.slice(0, 12));
      persistQuickCommands();
      renderQuickCommands();
      resetQuickCommandForm();
    });

    quickCommandResetBtn?.addEventListener('click', () => {
      resetQuickCommandForm();
    });

    // 管理快捷指令界面（<details>）开合按监视器入桶：toggle 对程序赋值同样触发，
    // 切换恢复时写回同值无副作用
    quickCommandEditor?.addEventListener('toggle', () => {
      if (activeMonitorId) { activeBucket().qcManageOpen = quickCommandEditor.open; }
    });
  }

  function bindResizeActions() {
    if (!(resizeHandle && sendSection && contentWrapper instanceof HTMLElement)) {
      return;
    }

    const MIN_LOG_HEIGHT = 60;
    const MIN_SEND_HEIGHT = 60;
    let dragging = false;
    let startY = 0;
    let startHeight = 0;
    let wrapperHeight = 0;

    resizeHandle.addEventListener('mousedown', (event) => {
      event.preventDefault();
      dragging = true;
      startY = event.clientY;
      startHeight = sendSection.offsetHeight;
      wrapperHeight = contentWrapper.clientHeight;
      document.body.style.cursor = 'ns-resize';
      document.body.style.userSelect = 'none';
    });

    document.addEventListener('mousemove', (event) => {
      if (!dragging) {
        return;
      }

      const delta = startY - event.clientY;
      const maxHeight = Math.max(
        MIN_SEND_HEIGHT,
        wrapperHeight - MIN_LOG_HEIGHT - resizeHandle.offsetHeight,
      );
      const nextHeight = Math.max(MIN_SEND_HEIGHT, Math.min(maxHeight, startHeight + delta));
      sendSection.style.flexBasis = nextHeight + 'px';
    });

    document.addEventListener('mouseup', () => {
      if (!dragging) {
        return;
      }
      dragging = false;
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
      saveCurrentLayout();
      saveState();
    });
  }

  function handleConnectionToggle() {
    const bucket = activeBucket();
    if (bucket.connected) {
      vscode.postMessage({ type: 'disconnect', monitorId: activeMonitorId });
      return;
    }

    const config = collectCurrentConfig();
    vscode.postMessage({ type: 'connect', monitorId: activeMonitorId, ...config });
  }

  function getActiveSendHeight() {
    return normalSendHeight;
  }

  function getDefaultSendHeight() {
    return DEFAULT_NORMAL_SEND_HEIGHT;
  }

  function applyCurrentLayout() {
    if (!sendSection) {
      return;
    }

    const nextHeight = getActiveSendHeight();
    sendSection.style.flexBasis = `${nextHeight ?? getDefaultSendHeight()}%`;
  }

  function saveCurrentLayout() {
    if (!(sendSection && contentWrapper instanceof HTMLElement)) {
      return;
    }

    const wrapperHeight = contentWrapper.clientHeight;
    if (!wrapperHeight) {
      return;
    }

    const nextHeight = Math.max(10, Math.min(90, (sendSection.offsetHeight / wrapperHeight) * 100));
    normalSendHeight = nextHeight;
    vscode.postMessage({ type: 'savePanelLayout', normalSendHeight: nextHeight });
  }

  function updateConnectionButtons() {
    const bucket = activeBucket();
    if (monitorConnectBtn) {
      monitorConnectBtn.textContent = bucket.connected ? t('connectClose') : t('connectOpen');
      monitorConnectBtn.classList.toggle('status-action-primary', !bucket.connected);
      monitorConnectBtn.classList.toggle('status-action-danger', bucket.connected);
    }

    updateMonitorConfigChips();
  }

  function applyUiState(uiState) {
    normalSendHeight = typeof uiState?.normalSendHeight === 'number'
      ? uiState.normalSendHeight
      : normalSendHeight;

    updateConnectionButtons();
    applyCurrentLayout();
  }

  // 终端行编辑与 RX 行模拟已上移扩展侧（TerminalSession），
  // webview 通过 terminalKey 意图输入、terminalState 快照渲染。

  function unescapeSendText(text) {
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

  /** 向宿主发送周期发送指令（定时器在宿主侧，单实例不会双发） */
  function postPeriodicCommand(enabled) {
    const text = sendInput?.value || '';
    const hexSend = !!optHexSend?.checked;
    vscode.postMessage({
      type: 'setPeriodicSend',
      monitorId: activeMonitorId,
      enabled,
      intervalMs: Math.max(10, parseInt(periodicIntervalInput?.value || '1000', 10) || 1000),
      text,
      // 与手动发送一致：文本模式先解释 \r \n \t \xNN 转义再落串口
      payload: hexSend ? text : unescapeSendText(text),
      hexSend,
      echo: !!optEcho?.checked,
    });
  }

  function clampPeriodicInterval() {
    if (!periodicIntervalInput) {
      return;
    }
    const value = parseInt(periodicIntervalInput.value, 10);
    const clamped = Number.isFinite(value) ? Math.max(10, value) : 1000;
    periodicIntervalInput.value = String(clamped);
  }

  /** 周期发送运行中：把回显/HEX/发送文本等来源同步给宿主定时器 */
  function syncPeriodicSource() {
    if (activeBucket().periodic.enabled) {
      postPeriodicCommand(true);
    }
  }

  // 周期发送的定时器在扩展宿主侧（MonitorHost.setPeriodicSend）：
  // 本地仅发送指令 + 通过 periodicState 广播同步勾选状态，天然不会双发。

  function updateSendControlsDisabled() {
    const connected = activeBucket().connected;
    quickCommandList?.querySelectorAll('.quick-command-chip').forEach((button) => {
      if (button instanceof HTMLButtonElement) {
        button.disabled = !connected;
      }
    });
  }

  function formatLogTimestamp() {
    const now = new Date();
    return `[${now.toTimeString().split(' ')[0]}.${String(now.getMilliseconds()).padStart(3, '0')}]`;
  }

  /** HEX 发送回显：与宿主共用 media/hex-format.js（大写、两字符一组） */
  function normalizeHexInput(text) {
    const api = /** @type {any} */ (window).HexFormat;
    if (api && typeof api.normalizeHexInput === 'function') {
      return api.normalizeHexInput(text);
    }
    return String(text || '').replace(/\s+/g, '').toUpperCase().replace(/(..)/g, '$1 ').trim();
  }

  function syncBaudratePreset() {
    if (!baudratePresetSelect) {
      return;
    }
    const baud = baudrateInput?.value || '';
    baudratePresetSelect.value = Array.from(baudratePresetSelect.options).some((option) => option.value === baud)
      ? baud
      : '';
  }

  function collectCurrentConfig() {
    return {
      port: portSelect?.value || '',
      baudRate: parseInt(baudrateInput?.value || '115200', 10),
      dataBits: parseInt(databitsSelect?.value || '8', 10),
      parity: paritySelect?.value || 'none',
      stopBits: parseFloat(stopbitsSelect?.value || '1'),
      flowControl: flowControlSelect?.value || 'none',
      lineEnding: lineEndingSelect?.value || 'none',
      showTimestamp: !!optTimestamp?.checked,
      hexMode: !!optHex?.checked,
      encoding: encodingSelect?.value || 'utf8',
      rxIdleWrapMs: Math.max(1, parseInt(rxIdleWrapInput?.value || '20', 10) || 20),
    };
  }

  /**
   * 在端口下拉里选中目标端口。
   * 端口不在列表时插入 `(not available)` 占位项并选中它：既保留上次保存的选择，
   * 也避免静默选中列表里的第一个设备（可能连到别的板子）。
   * @param {string} port
   */
  function applyPortSelection(port) {
    if (!portSelect) { return; }
    // 清掉上一次插入的占位/失效项（同一表单在多监视器间切换，不能残留别的端口）
    portSelect
      .querySelectorAll('option[data-port-placeholder="1"], option[data-port-missing="1"]')
      .forEach((option) => option.remove());
    if (!port) {
      // 清空选择：补一个空占位项，避免下拉默认展示第一个设备
      const placeholder = document.createElement('option');
      placeholder.value = '';
      placeholder.textContent = t('selectPort');
      placeholder.dataset.portPlaceholder = '1';
      portSelect.insertBefore(placeholder, portSelect.firstChild);
      portSelect.value = '';
      return;
    }
    const exists = Array.from(portSelect.options).some((option) => option.value === port);
    if (!exists) {
      const missing = document.createElement('option');
      missing.value = port;
      missing.textContent = `${port} ${t('notAvailable')}`;
      missing.dataset.portMissing = '1';
      portSelect.insertBefore(missing, portSelect.firstChild);
    }
    portSelect.value = port;
  }

  /**
   * @param {{ port: string; baudRate: number; dataBits: number; parity: string; stopBits: number; flowControl?: string; lineEnding: string; showTimestamp: boolean; hexMode: boolean; encoding?: string; rxIdleWrapMs?: number }} config
   */
  function applyConfigToInputs(config) {
    if (portSelect) {
      // 端口列表可能晚于配置到达：记住目标端口，updatePorts 重建选项后再选中
      pendingPort = config.port || '';
      applyPortSelection(pendingPort);
    }
    if (baudrateInput) { baudrateInput.value = String(config.baudRate || 115200); }
    if (databitsSelect) { databitsSelect.value = String(config.dataBits || 8); }
    if (paritySelect) { paritySelect.value = config.parity || 'none'; }
    if (stopbitsSelect) { stopbitsSelect.value = String(config.stopBits || 1); }
    if (flowControlSelect) { flowControlSelect.value = config.flowControl || 'none'; }
    if (lineEndingSelect) { lineEndingSelect.value = config.lineEnding || 'none'; }
    if (optTimestamp) { optTimestamp.checked = !!config.showTimestamp; }
    if (optHex) { optHex.checked = !!config.hexMode; }
    if (encodingSelect) { encodingSelect.value = config.encoding === 'gbk' ? 'gbk' : 'utf8'; }
    if (rxIdleWrapInput) { rxIdleWrapInput.value = String(config.rxIdleWrapMs || 20); }
    // logBufferKB 是全局设置：不从各监视器配置读取（仅由 updateLogBuffer 消息驱动），
    // 否则切换监视器会按各桶的旧值来回漂移视图渲染上限
    syncBaudratePreset();
    updateMonitorConfigChips();
  }

  /** 将广播回来的显示选项应用到表单（不触发 change 事件） */
  function applySettingsToForm(settings) {
    if (settings.showTimestamp !== undefined && optTimestamp) { optTimestamp.checked = !!settings.showTimestamp; }
    if (settings.hexMode !== undefined && optHex) { optHex.checked = !!settings.hexMode; }
    if (settings.lineEnding !== undefined && lineEndingSelect) { lineEndingSelect.value = settings.lineEnding; }
    if (settings.encoding !== undefined && encodingSelect) { encodingSelect.value = settings.encoding === 'gbk' ? 'gbk' : 'utf8'; }
    if (settings.rxIdleWrapMs !== undefined && rxIdleWrapInput) {
      rxIdleWrapInput.value = String(Math.max(1, Math.min(60000, Math.floor(settings.rxIdleWrapMs) || 20)));
    }
    if (settings.port !== undefined) {
      // 宿主清空了端口（设备已不在）：表单同步清空，避免看起来还连着别的设备
      pendingPort = settings.port || '';
      applyPortSelection(settings.port || '');
    }
  }

  // ---- 跨视口 UI 状态同步（侧边栏 ↔ 编辑器面板）----
  /** 收集当前视口的完整 UI 状态（显示选项 + 发送选项 + 视图选项 + 串口配置表单 + 发送草稿） */
  function collectUiState() {
    return {
      showTimestamp: !!optTimestamp?.checked,
      hexMode: !!optHex?.checked,
      lineEnding: lineEndingSelect?.value || 'none',
      encoding: encodingSelect?.value || 'utf8',
      rxIdleWrapMs: Math.max(1, parseInt(rxIdleWrapInput?.value || '20', 10) || 20),
      hexSend: !!optHexSend?.checked,
      echo: !!optEcho?.checked,
      autoScroll: !!optAutoScroll?.checked,
      frozenLog,
      logFilter: logSearchInput?.value || '',
      sendDraft: sendInput?.value || '',
      periodicInterval: Math.max(10, parseInt(periodicIntervalInput?.value || '1000', 10) || 1000),
      config: collectCurrentConfig(),
    };
  }

  function broadcastUiState() {
    if (!activeMonitorId) { return; }
    const state = collectUiState();
    const bucket = bucketFor(activeMonitorId);
    bucket.ui = state; // 本视口即时入桶
    bucket.sendDraft = state.sendDraft;
    vscode.postMessage({ type: 'uiStateChange', monitorId: activeMonitorId, state });
  }

  /** 全新监视器的默认纯 UI 状态（与 webview HTML 初始勾选一致：
   * 时间戳/回显/自动滚动开、HEX 发送关、未冻结、无过滤）。bucket.ui 缺失
   * （新建监视器本窗/他窗创建，尚未有自己的状态）时按此回退，不继承上一个监视器 */
  function defaultUiState() {
    return {
      showTimestamp: true,
      hexSend: false,
      echo: true,
      autoScroll: true,
      frozenLog: false,
      logFilter: '',
      periodicInterval: 1000,
    };
  }

  /** 应用另一视口同步来的 UI 状态（程序赋值不触发事件，无回环） */
  function applyUiStateSync(state) {
    if (!state) { return; }
    const previousFrozen = frozenLog;
    const previousFilter = activeLogFilter;
    applySettingsToForm(state);
    if (optHexSend) { optHexSend.checked = !!state.hexSend; updateSendPlaceholder(); }
    // 周期发送勾选由宿主 periodicState 广播驱动（此处不处理，避免双视口各自启停）
    if (optEcho) { optEcho.checked = !!state.echo; }
    if (optAutoScroll) { optAutoScroll.checked = !!state.autoScroll; }
    frozenLog = !!state.frozenLog;
    updateFreezeButton();
    if (typeof state.logFilter === 'string' && logSearchInput) {
      logSearchInput.value = state.logFilter;
      activeLogFilter = state.logFilter.trim().toLowerCase();
    }
    // 周期数值：未运行时随另一视口同步（运行中由宿主 periodicState 广播）
    if (typeof state.periodicInterval === 'number' && periodicIntervalInput
      && document.activeElement !== periodicIntervalInput) {
      const interval = Math.max(10, Math.floor(state.periodicInterval) || 1000);
      periodicIntervalInput.value = String(interval);
      if (!activeBucket().periodic.enabled) {
        activeBucket().periodic.intervalMs = interval;
      }
    }
    // 发送框草稿跨视口同步（本框正被编辑时不覆盖，避免打断输入）
    if (typeof state.sendDraft === 'string' && sendInput && document.activeElement !== sendInput) {
      if (sendInput.value !== state.sendDraft) {
        sendInput.value = state.sendDraft;
        const bucket = bucketFor(activeMonitorId);
        bucket.sendDraft = state.sendDraft;
      }
    }
    if (state.config) {
      applyConfigToInputs(state.config);
      const bucket = activeBucket();
      bucket.config = { ...(bucket.config || {}), ...state.config };
    }
    saveState();
    // 仅在冻结/过滤确实变化时重建视图（打字等高频同步不重建日志 DOM）
    if (previousFrozen !== frozenLog || previousFilter !== activeLogFilter) {
      renderLogArea(true, { preserveScroll: true });
    }
  }

  function persistCurrentConfigDraft() {
    if (!activeMonitorId) { return; }
    vscode.postMessage({ type: 'saveConfig', monitorId: activeMonitorId, config: collectCurrentConfig() });
  }

  /** 快捷指令维护模式（serialagent-plus.quickCommandsScope）：shared=共用（默认）/ per-monitor=按监视器。

  /** 当前生效的快捷指令列表：shared 模式取共用列表，per-monitor 取当前监视器的桶 */
  function activeQuickCommands() {
    return qcScope === 'shared' ? sharedQuickCommands : activeBucket().quickCommands;
  }

  /** 替换当前生效的快捷指令列表（保存前本地更新，随后 persist 上送） */
  function setActiveQuickCommands(next) {
    if (qcScope === 'shared') {
      sharedQuickCommands = next;
    } else {
      activeBucket().quickCommands = next;
    }
  }

  function persistQuickCommands() {
    if (qcScope === 'shared') {
      vscode.postMessage({ type: 'saveQuickCommands', commands: sharedQuickCommands });
      return;
    }
    if (!activeMonitorId) { return; }
    vscode.postMessage({ type: 'saveQuickCommands', monitorId: activeMonitorId, commands: activeBucket().quickCommands });
  }

  function renderQuickCommands() {
    renderQuickCommandButtons();
    renderQuickCommandManager();
  }

  function renderQuickCommandButtons() {
    if (!quickCommandList) {
      return;
    }

    const quickCommands = activeQuickCommands();
    quickCommandBar?.classList.toggle('hidden', quickCommands.length === 0);
    quickCommandList.innerHTML = '';
    if (quickCommands.length === 0) {
      return;
    }

    quickCommands.forEach((command) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'quick-command-chip';
      button.textContent = command.label;
      button.title = command.value;
      button.addEventListener('click', () => {
        sendData(command.value, !!command.hexSend);
      });
      button.disabled = !activeBucket().connected;
      quickCommandList.appendChild(button);
    });
    updateSendControlsDisabled();
  }

  function renderQuickCommandManager() {
    if (!quickCommandManageList) {
      return;
    }

    quickCommandManageList.innerHTML = '';

    activeQuickCommands().forEach((command) => {
      const row = document.createElement('div');
      row.className = 'quick-command-manage-item';

      const meta = document.createElement('div');
      meta.className = 'quick-command-manage-meta';
      meta.textContent = `${command.label} · ${command.hexSend ? t('qcHex') : t('qcText')} · ${command.value}`;

      const editBtn = document.createElement('button');
      editBtn.type = 'button';
      editBtn.className = 'btn-secondary btn-compact';
      editBtn.textContent = t('qcEdit');
      editBtn.addEventListener('click', () => {
        editingQuickCommandId = command.id;
        if (quickCommandLabelInput) { quickCommandLabelInput.value = command.label; }
        if (quickCommandValueInput) { quickCommandValueInput.value = command.value; }
        if (quickCommandHexInput) { quickCommandHexInput.checked = !!command.hexSend; }
      });

      const deleteBtn = document.createElement('button');
      deleteBtn.type = 'button';
      deleteBtn.className = 'btn-secondary btn-compact';
      deleteBtn.textContent = t('qcDelete');
      deleteBtn.addEventListener('click', () => {
        setActiveQuickCommands(activeQuickCommands().filter((item) => item.id !== command.id));
        persistQuickCommands();
        renderQuickCommands();
        if (editingQuickCommandId === command.id) {
          resetQuickCommandForm();
        }
      });

      row.appendChild(meta);
      row.appendChild(editBtn);
      row.appendChild(deleteBtn);
      quickCommandManageList.appendChild(row);
    });
  }

  function resetQuickCommandForm() {
    editingQuickCommandId = '';
    if (quickCommandLabelInput) { quickCommandLabelInput.value = ''; }
    if (quickCommandValueInput) { quickCommandValueInput.value = ''; }
    if (quickCommandHexInput) { quickCommandHexInput.checked = false; }
  }

  function createId(prefix) {
    return `${prefix}-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
  }

  function updateSendPlaceholder() {
    if (!sendInput) {
      return;
    }
    sendInput.placeholder = optHexSend?.checked
        ? t('sendHexPh')
        : t('sendPh');
  }

  function doSend(selectAfterSend = true) {
    doSendFor(activeMonitorId, selectAfterSend);
    if (selectAfterSend) {
      sendInput?.select();
    }
  }

  function doSendFor(monitorId, selectAfterSend = true) {
    const bucket = bucketFor(monitorId);
    const text = (monitorId === activeMonitorId && sendInput) ? sendInput.value : bucket.sendDraft;
    if (!text || !text.trim()) {
      return;
    }
    if (!bucket.connected) {
      bucket.pendingSendAfterConnect = true;
      const config = bucket.config || collectCurrentConfig();
      vscode.postMessage({ type: 'connect', monitorId, ...config });
      return;
    }
    sendDataFor(monitorId, text, !!optHexSend?.checked);
    void selectAfterSend;
  }

  function sendData(text, hexSend) {
    sendDataFor(activeMonitorId, text, hexSend);
  }

  function sendDataFor(monitorId, text, hexSend) {
    const bucket = bucketFor(monitorId);
    if (!bucket.connected) {
      return;
    }
    const payload = hexSend ? text : unescapeSendText(text);
    // 回显文本同时交给宿主存入回放环：切换监视器后再切回时快照仍包含手动发送回显
    let echoText = '';
    if (monitorId === activeMonitorId && optEcho?.checked) {
      const tsPrefix = optTimestamp?.checked ? `${formatLogTimestamp()} ` : '';
      if (hexSend) {
        echoText = `${tsPrefix}TX HEX>> ${normalizeHexInput(payload)}`;
      } else {
        echoText = payload.split('\n').map((line) => `${tsPrefix}TX>> ${line}`).join('\n');
      }
    }
    vscode.postMessage({
      type: 'sendData',
      monitorId,
      text: payload,
      hexSend,
      lineEnding: lineEndingSelect?.value || 'none',
      echoText,
    });
    if (echoText) {
      appendLogEntry(echoText, 'echo', monitorId);
    }

    const historyIndex = bucket.sendHistory.indexOf(text);
    if (historyIndex !== -1) {
      bucket.sendHistory.splice(historyIndex, 1);
    }
    bucket.sendHistory.unshift(text);
    if (bucket.sendHistory.length > MAX_HISTORY) {
      bucket.sendHistory.pop();
    }
    if (monitorId === activeMonitorId) {
      updateHistorySelect();
    }
    vscode.postMessage({ type: 'saveSendHistory', monitorId, history: bucket.sendHistory });
    saveState();
  }

  function updateHistorySelect() {
    if (!historyMenu) {
      return;
    }

    const sendHistory = activeBucket().sendHistory;
    historyMenu.innerHTML = '';
    if (sendHistory.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'history-empty';
      empty.textContent = t('noHistory');
      historyMenu.appendChild(empty);
      return;
    }

    sendHistory.forEach((item, index) => {
      const row = document.createElement('div');
      row.className = 'history-item';

      const textSpan = document.createElement('span');
      textSpan.className = 'history-text';
      textSpan.textContent = item.length > 50 ? item.substring(0, 47) + '...' : item;
      textSpan.title = item;
      textSpan.addEventListener('click', () => {
        if (sendInput) {
          sendInput.value = item;
          sendInput.focus();
          saveState();
        }
        setHistoryOpen(false);
      });

      const deleteBtn = document.createElement('button');
      deleteBtn.className = 'history-delete';
      deleteBtn.textContent = '\u00d7';
      deleteBtn.title = t('historyDeleteTip');
      deleteBtn.addEventListener('click', (event) => {
        event.stopPropagation();
        sendHistory.splice(index, 1);
        updateHistorySelect();
        vscode.postMessage({ type: 'saveSendHistory', monitorId: activeMonitorId, history: sendHistory });
      });

      row.appendChild(textSpan);
      row.appendChild(deleteBtn);
      historyMenu.appendChild(row);
    });
  }

  /** 追加日志到当前激活监视器的桶（每个视口只保留自己正在看的那份日志；其余监视器切回时按快照回放） */
  function appendLogEntry(text, kind, monitorId) {
    if ((monitorId || activeMonitorId) !== activeMonitorId) { return; }
    const bucket = activeBucket();
    const log = bucket.log;
    log.texts.push(text);
    log.kinds.push(kind === 'echo');
    log.bytes += utf8ByteLength(text);
    // 总字节数上限（Buffer KB 配置），从最旧端丢弃（至少保留最新一条）。
    // 累计淘汰数供增量渲染对齐 DOM 头部：淘汰数与新增数交织时，
    // "consumed - length" 的净差无法还原真实淘汰量（会把新行吞掉不渲染）
    while (log.texts.length - log.head > 1 && log.bytes > logRenderBytesLimit()) {
      log.bytes -= utf8ByteLength(log.texts[log.head]);
      log.head += 1;
      log.evicted += 1;
    }
    compactLogStore(log);
    scheduleRender(); // 增量渲染（冻结/选中时内部跳过，数据静默累积）
  }

  /** 日志区内是否有未收起的文本选区（innerHTML 重建会摧毁选区） */
  function logAreaHasSelection() {
    const selection = document.getSelection();
    if (!selection || selection.isCollapsed || selection.rangeCount === 0) {
      return false;
    }
    const anchor = selection.anchorNode;
    const focus = selection.focusNode;
    return !!logArea && !!anchor && !!focus && logArea.contains(anchor) && logArea.contains(focus);
  }

  // 取消选中后立即补渲染选中期间累积的日志（不等下一次数据到达）；
  // 保留当前滚动位置：用户刚复制完不该被拉回最后一行
  let logAreaWasSelected = false;
  document.addEventListener('selectionchange', () => {
    const selected = logAreaHasSelection();
    if (logAreaWasSelected && !selected && !frozenLog) {
      renderLogArea(true, { preserveScroll: true });
    }
    logAreaWasSelected = selected;
  });

  // ---- 高频渲染路径：持久节点 + 增量追加 + rAF 合并 ----
  // 大流量下（数百 KB）每次全量 innerHTML 重建是 O(N) 卡顿来源：
  // 提交行放入持久容器只追加新行、字节淘汰时同步裁头；实时行独立更新；
  // 多次数据到达合并到一帧渲染。
  // DOM 渲染上限：默认只保留最近 1000 行（serialagent-plus.logRenderLines，
  // 0 = 渲染数据桶全部行）；完整数据仍在桶中（Save/Copy/过滤不受影响）。
  const logEntriesContainer = document.createElement('div');
  const liveLineDiv = document.createElement('div');
  liveLineDiv.className = 'log-line rx-live-line';
  // consumed：下一条待渲染条目在桶内的绝对下标（含已淘汰条目）
  let domRenderState = { bucketId: '', consumed: 0, filter: '' };
  let renderRafPending = false;

  function scheduleRender() {
    if (renderRafPending) { return; }
    renderRafPending = true;
    requestAnimationFrame(() => {
      renderRafPending = false;
      if (!logArea || frozenLog || logAreaHasSelection()) { return; }
      renderEntriesIncremental();
      updateLiveLine();
      if (optAutoScroll?.checked) { scrollLogToBottom(); }
    });
  }

  function renderEntriesIncremental() {
    const log = activeBucket().log;
    if (
      domRenderState.bucketId !== activeMonitorId
      // 过滤视图必须走全量：增量路径直接追加原始条目，且 DOM 头节点与
      // 原始条目的淘汰差量不再一一对应（DOM 里是过滤后的子集）
      || !!activeLogFilter
      || domRenderState.filter !== activeLogFilter
      || !logEntriesContainer.isConnected
      || !liveLineDiv.isConnected
    ) {
      renderLogArea(true); // 桶切换 / 过滤 / 结构异常：退回全量（受 RENDER_CAP 保护）
      return;
    }
    const retained = log.texts.length - log.head;
    const newCount = log.evicted + retained;
    const cap = renderLineCap();
    if (cap === Infinity) {
      // logRenderLines=0（渲染全部桶内行）时没有 cap 裁头兜底：DOM 头部已被
      // 数据桶淘汰的行必须随淘汰删除，否则会永久滞留 DOM（无界增长）。
      // DOM 行的绝对下标区间为 [consumed - children.length, consumed)（增量路径连续追加）
      const firstAbs = domRenderState.consumed - logEntriesContainer.children.length;
      const stale = log.evicted - firstAbs;
      if (stale > 0) {
        let toRemove = Math.min(stale, logEntriesContainer.children.length);
        while (toRemove-- > 0) {
          logEntriesContainer.removeChild(logEntriesContainer.firstChild);
        }
      }
    }
    if (domRenderState.consumed < newCount) {
      // consumed 与桶下标对齐：绝对下标 i 的物理位置 = head + (i - evicted)。
      // consumed 落后于 evicted（单帧大量行 / 淘汰先于渲染）时从 evicted 起步，
      // 避免物理下标落到已淘汰死区读到 undefined
      const start = cap === Infinity
        ? Math.max(domRenderState.consumed, log.evicted)
        : Math.max(domRenderState.consumed, log.evicted, newCount - cap);
      const fragment = document.createDocumentFragment();
      for (let i = start; i < newCount; i++) {
        const phys = log.head + (i - log.evicted);
        const line = document.createElement('div');
        line.className = log.kinds[phys] ? 'log-line log-echo' : 'log-line';
        line.textContent = log.texts[phys];
        fragment.appendChild(line);
      }
      logEntriesContainer.appendChild(fragment);
      domRenderState.consumed = newCount;
    }
    // 渲染上限裁头
    while (cap !== Infinity && logEntriesContainer.children.length > cap) {
      logEntriesContainer.removeChild(logEntriesContainer.firstChild);
    }
  }

  function updateLiveLine() {
    if (!logArea) { return; }
    const terminal = activeBucket().terminal;
    const liveLine = terminal.liveLine;
    const deviceLine = terminal.deviceLine;
    const before = terminal.buffer.slice(0, terminal.caret);
    const after = terminal.buffer.slice(terminal.caret);
    const caretText = `${before}\u258c${after}`;
    if (!liveLine) {
      liveLineDiv.textContent = `> ${caretText}`;
    } else if (deviceLine !== null && liveLine.endsWith(deviceLine)) {
      liveLineDiv.textContent = liveLine.slice(0, -deviceLine.length) + caretText;
    } else if (deviceLine !== null) {
      // 同步态但实时行与同步命令不匹配（罕见分片）：信任设备行，光标置于行尾
      liveLineDiv.textContent = `${liveLine}\u258c`;
    } else {
      liveLineDiv.textContent = liveLine + caretText;
    }
    if (!liveLineDiv.isConnected) {
      logArea.appendChild(liveLineDiv);
    }
  }

  function renderLogArea(force, options) {
    if (!logArea) {
      return;
    }
    // 冻结或正在选中日志文本时跳过重建：冻结应完全停住视图（数据仍持续累积，
    // 解冻后一次性刷新）；选中期间重建会丢失选区，导致 Ctrl+C 复制不到内容
    if (!force && (frozenLog || logAreaHasSelection())) {
      return;
    }

    // 保留阅读位置：取消选中/同步状态触发的重建不该把视图拉回最后一行
    const preserveScroll = !!(options && options.preserveScroll);
    const previousScrollTop = logArea.scrollTop;
    const wasAtBottom = logArea.scrollHeight - logArea.scrollTop - logArea.clientHeight <= 4;

    logArea.innerHTML = '';
    logEntriesContainer.innerHTML = '';

    // 只渲染最近 N 行（renderLineCap；0 = 全量），完整数据在桶中
    const log = activeBucket().log;
    const cap = renderLineCap();
    const fragment = document.createDocumentFragment();
    const appendRow = (phys) => {
      const line = document.createElement('div');
      line.className = log.kinds[phys] ? 'log-line log-echo' : 'log-line';
      line.textContent = log.texts[phys];
      fragment.appendChild(line);
    };
    const retained = log.texts.length - log.head;
    const total = log.evicted + retained;
    if (activeLogFilter) {
      const matched = [];
      for (let phys = log.head; phys < log.texts.length; phys++) {
        if (log.texts[phys].toLowerCase().includes(activeLogFilter)) { matched.push(phys); }
      }
      const first = cap === Infinity ? 0 : Math.max(0, matched.length - cap);
      for (let i = first; i < matched.length; i++) { appendRow(matched[i]); }
    } else {
      const skip = cap === Infinity ? 0 : Math.max(0, retained - cap);
      for (let phys = log.head + skip; phys < log.texts.length; phys++) { appendRow(phys); }
    }
    logEntriesContainer.appendChild(fragment);
    logArea.appendChild(logEntriesContainer);
    updateLiveLine();

    domRenderState = {
      bucketId: activeMonitorId,
      // consumed = 已渲染的桶内绝对下标（含已淘汰条目）
      consumed: total,
      filter: activeLogFilter,
    };
    updateEmptyState();

    if (preserveScroll && !wasAtBottom) {
      logArea.scrollTop = previousScrollTop; // 原本在看历史：原地不动，忽略 AutoScroll
    } else if (optAutoScroll?.checked && !frozenLog) {
      scrollLogToBottom();
    }
  }

  /** 日志区当前渲染的文本列表：与 renderLogArea 一致，先按搜索过滤，再只保留最近 renderLineCap() 行 */
  function getVisibleLogTexts() {
    const log = activeBucket().log;
    const out = [];
    for (let phys = log.head; phys < log.texts.length; phys++) {
      const text = log.texts[phys];
      if (!activeLogFilter || text.toLowerCase().includes(activeLogFilter)) { out.push(text); }
    }
    const cap = renderLineCap();
    return out.length > cap ? out.slice(out.length - cap) : out;
  }

  function getVisibleLogText() {
    return getVisibleLogTexts().join('\n');
  }

  /** 当前日志桶的全部文本列表（不受渲染行数上限/搜索过滤影响） */
  function getAllLogTexts() {
    const log = activeBucket().log;
    return log.texts.slice(log.head);
  }

  /** 全量日志文本：整个日志桶（不受渲染行数上限/搜索过滤影响） */
  function getAllLogText() {
    return getAllLogTexts().join('\n');
  }

  /** 复制文本：优先 Clipboard API，失败回退 execCommand（webview 权限差异兜底） */
  async function copyLogText(text) {
    if (!text.length) { return; }
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const range = document.createRange();
      if (logArea) {
        range.selectNodeContents(logArea);
        const selection = window.getSelection();
        selection?.removeAllRanges();
        selection?.addRange(range);
        document.execCommand('copy');
        selection?.removeAllRanges();
      }
    }
  }

  /** 摆放分体键菜单：position: fixed 以 webview 视口为基准，不受各层 overflow 裁剪。
   * 按优先级挑选完整落在视口内的位置：右下（首选，左缘与按钮左缘对齐、向右下延伸）
   * → 左下（右侧越界时改与按钮右缘对齐）→ 右上（下方越界时翻到按钮上方）→ 左上；
   * 四个方向都放不下时钳制在视口内（菜单自身 max-height + 滚动，始终完整可见）。*/
  function positionSplitMenu(menu, moreBtn) {
    const margin = 4;
    const gap = 2;
    const anchorRect = moreBtn.getBoundingClientRect();
    const menuRect = menu.getBoundingClientRect();
    const viewportWidth = window.innerWidth;
    const viewportHeight = window.innerHeight;

    const belowTop = anchorRect.bottom + gap;
    const aboveTop = anchorRect.top - gap - menuRect.height;
    const rightLeft = anchorRect.left;
    const leftLeft = anchorRect.right - menuRect.width;
    const candidates = [
      { left: rightLeft, top: belowTop }, // 右下（首选）
      { left: leftLeft, top: belowTop },  // 右下放不下：与按钮右缘对齐向左下展开
      { left: rightLeft, top: aboveTop }, // 下方放不下：向右上展开
      { left: leftLeft, top: aboveTop },  // 左上
    ];
    const fits = (pos) => pos.left >= margin
      && pos.left + menuRect.width <= viewportWidth - margin
      && pos.top >= margin
      && pos.top + menuRect.height <= viewportHeight - margin;
    const chosen = candidates.find(fits);
    let left;
    let top;
    if (chosen) {
      left = chosen.left;
      top = chosen.top;
    } else {
      // 没有完整可见的候选：仍优先保持向下（下方放不下且上方放得下才向上），横向钳制在视口内
      top = belowTop + menuRect.height <= viewportHeight - margin || aboveTop < margin
        ? Math.min(belowTop, viewportHeight - menuRect.height - margin)
        : aboveTop;
      left = rightLeft + menuRect.width <= viewportWidth - margin ? rightLeft : leftLeft;
      left = Math.max(margin, Math.min(left, viewportWidth - menuRect.width - margin));
      top = Math.max(margin, top);
    }
    menu.style.left = `${Math.round(left)}px`;
    menu.style.top = `${Math.round(top)}px`;
  }

  /** 视口尺寸/滚动变化时让已打开的菜单跟随锚点按钮（仍保证留在视口内） */
  function repositionOpenSplitMenus() {
    if (copyLogMenu && copyLogMoreBtn && !copyLogMenu.classList.contains('hidden')) {
      positionSplitMenu(copyLogMenu, copyLogMoreBtn);
    }
    if (saveLogMenu && saveLogMoreBtn && !saveLogMenu.classList.contains('hidden')) {
      positionSplitMenu(saveLogMenu, saveLogMoreBtn);
    }
  }
  window.addEventListener('resize', repositionOpenSplitMenus);
  document.addEventListener('scroll', repositionOpenSplitMenus, true);

  /** 菜单开合（复制/保存共用）：next 缺省翻转；先移除 hidden 再量尺寸定位 */
  function toggleSplitMenu(menu, moreBtn, open) {
    if (!menu || !moreBtn) { return; }
    const next = open === undefined ? menu.classList.contains('hidden') : open;
    if (next) {
      // 相互互斥：打开一个收起另一个
      const other = menu === copyLogMenu ? saveLogMenu : copyLogMenu;
      const otherBtn = menu === copyLogMenu ? saveLogMoreBtn : copyLogMoreBtn;
      other?.classList.add('hidden');
      otherBtn?.setAttribute('aria-expanded', 'false');
      menu.classList.remove('hidden');
      positionSplitMenu(menu, moreBtn);
    } else {
      menu.classList.add('hidden');
    }
    moreBtn.setAttribute('aria-expanded', next ? 'true' : 'false');
  }

  /** 复制选项菜单开合 */
  function toggleCopyLogMenu(open) {
    toggleSplitMenu(copyLogMenu, copyLogMoreBtn, open);
  }

  /** 保存选项菜单开合 */
  function toggleSaveLogMenu(open) {
    toggleSplitMenu(saveLogMenu, saveLogMoreBtn, open);
  }

  function updateEmptyState() {
    if (!logEmptyState) {
      return;
    }
    logEmptyState.classList.add('hidden');
  }

  function updateFreezeButton() {
    if (!freezeBtn) {
      return;
    }
    freezeBtn.textContent = frozenLog ? t('resume') : t('freeze');
    freezeBtn.classList.toggle('btn-primary', frozenLog);
    freezeBtn.classList.toggle('btn-secondary', !frozenLog);
  }

  function scrollLogToBottom() {
    if (!logArea) {
      return;
    }
    logArea.scrollTop = logArea.scrollHeight;
  }

  function formatBytes(bytes) {
    if (bytes < 1024) { return bytes + ' B'; }
    if (bytes < 1048576) { return (bytes / 1024).toFixed(1) + ' KB'; }
    return (bytes / 1048576).toFixed(1) + ' MB';
  }

  function formatPortLabel(port) {
    const driverLabel = normalizeDriverLabel(port.driverLabel || port.friendlyName);
    if (driverLabel) {
      return `${port.path} ${driverLabel}`;
    }

    let label = port.path;
    if (port.manufacturer) { label += ' - ' + port.manufacturer; }
    if (port.vendorId) { label += ' (VID:' + port.vendorId + ')'; }
    return label;
  }

  function buildPortTooltip(port) {
    return [port.friendlyName, port.manufacturer, port.pnpId].filter(Boolean).join('\n');
  }

  function normalizeDriverLabel(label) {
    if (!label) {
      return '';
    }
    return String(label)
      .replace(/\s*\((COM\d+)\)\s*$/i, '')
      .replace(/\s+/g, ' ')
      .trim();
  }

  window.addEventListener('message', (event) => {
    const message = event.data;

    switch (message.type) {
      case 'updatePorts': {
        if (!portSelect) { break; }
        // 优先用恢复的/待选端口，其次保持当前选择（重建选项会丢失 selection）
        const previousValue = pendingPort || portSelect.value || '';
        pendingPort = '';
        portSelect.innerHTML = '';

        const ports = message.ports || [];
        if (ports.length === 0) {
          const option = document.createElement('option');
          option.value = '';
          option.textContent = t('noPorts');
          portSelect.appendChild(option);
          portSelect.value = '';
          break;
        }
        ports.forEach((port) => {
          const option = document.createElement('option');
          option.value = port.path;
          const label = formatPortLabel(port);
          option.textContent = label;
          option.title = buildPortTooltip(port);
          portSelect.appendChild(option);
        });

        applyPortSelection(previousValue || ports[0].path);
        break;
      }

      case 'updateStatus': {
        const id = message.monitorId;
        if (!id) { break; }
        const bucket = bucketFor(id);
        const wasConnected = bucket.connected;
        bucket.connected = !!message.connected;
        bucket.statusConnected = bucket.connected;
        bucket.statusPort = message.port || '';
        bucket.statusBaud = message.baudRate || 0;
        bucket.statusParity = message.parity || 'none';
        bucket.statusText = bucket.connected
          ? `${bucket.statusPort} @ ${bucket.statusBaud} ${PARITY_LABELS[bucket.statusParity] ?? PARITY_LABELS.none}`
          : '';
        if (!bucket.connected) {
          bucket.pendingSendAfterConnect = false;
          bucket.terminal = { liveLine: '', buffer: '', caret: 0, deviceLine: null };
          // 周期发送随断开停止：宿主侧停表并广播 periodicState（此处无需处理）
        }
        // 连接状态即时同步到标签（圆点）
        const meta = monitors.find((m) => m.id === id);
        if (meta) { meta.connected = bucket.connected; }
        renderMonitors();
        if (id !== activeMonitorId) { break; }

        if (statusDot) {
          statusDot.className = bucket.connected
            ? 'status-indicator status-connected'
            : 'status-indicator status-disconnected';
        }
        applyStatusText(bucket.statusText);
        updateConnectionButtons();
        [portSelect, baudratePresetSelect, baudrateInput, databitsSelect, paritySelect, stopbitsSelect, flowControlSelect].forEach((element) => {
          if (element) { element.disabled = bucket.connected; }
        });
        if (bucket.connected && bucket.pendingSendAfterConnect) {
          bucket.pendingSendAfterConnect = false;
          doSend();
        }
        updateSendControlsDisabled();
        updateEmptyState();
        // 连接成功钩子（可配置，默认关闭）：仅在断开→连接时收起配置抽屉
        if (!wasConnected && bucket.connected && collapseConfigOnConnect) {
          setConfigDrawerOpen(false);
          saveState();
        }
        break;
      }

      case 'logLines': {
        if (!message.monitorId || !Array.isArray(message.lines)) { break; }
        // 只接收当前显示监视器的日志（切换瞬间在途的旧监视器日志直接丢弃）
        if (message.monitorId !== activeMonitorId) { break; }
        // 宿主已统一打点时间戳并只下发一份最终显示文本
        for (let i = 0; i < message.lines.length; i++) {
          const line = message.lines[i];
          if (typeof line === 'string') {
            appendLogEntry(line, message.kind === 'echo' ? 'echo' : 'text', message.monitorId);
          }
        }
        break;
      }

      case 'settingsSync': {
        // 任一视口（侧边栏/编辑器面板）修改显示选项后，扩展广播同步所有视口
        if (!message.monitorId || !message.settings) { break; }
        const bucket = bucketFor(message.monitorId);
        bucket.config = { ...(bucket.config || {}), ...message.settings };
        if (message.monitorId === activeMonitorId) {
          applySettingsToForm(message.settings);
        }
        break;
      }

      case 'uiStateSync': {
        // 另一视口的完整 UI 状态（显示/发送/视图选项 + 串口配置表单）
        if (!message.monitorId || !message.state) { break; }
        const bucket = bucketFor(message.monitorId);
        bucket.ui = message.state;
        bucket.config = { ...(bucket.config || {}), ...(message.state.config || {}) };
        if (message.monitorId === activeMonitorId) {
          applyUiStateSync(message.state);
        }
        break;
      }

      case 'quickCommandsSync': {
        if (message.scope === 'shared') {
          // shared 模式：任一视口的编辑同步到共用列表（所有监视器一致）
          if (Array.isArray(message.commands)) {
            sharedQuickCommands = message.commands;
            renderQuickCommands();
          }
          break;
        }
        // per-monitor 模式：另一视口增删改后同步（按监视器分桶）
        if (Array.isArray(message.commands) && typeof message.monitorId === 'string' && message.monitorId) {
          bucketFor(message.monitorId).quickCommands = message.commands;
          if (message.monitorId === activeMonitorId) {
            renderQuickCommands();
          }
        }
        break;
      }

      case 'quickCommandsScopeChange': {
        // 维护模式切换（设置项变更）：更新数据源并重渲染（数据桥接已在扩展侧完成）
        if (message.scope === 'shared' || message.scope === 'per-monitor') {
          qcScope = message.scope;
          if (message.scope === 'shared' && Array.isArray(message.sharedQuickCommands)) {
            sharedQuickCommands = message.sharedQuickCommands;
          }
          renderQuickCommands();
        }
        break;
      }

      case 'triggerSync': {
        // 任一视口修改触发发送规则后，扩展广播同步所有视口
        if (!message.monitorId || !Array.isArray(message.triggers)) { break; }
        const bucket = bucketFor(message.monitorId);
        bucket.triggers = normalizeTriggers(message.triggers);
        // 展开且焦点不在触发行内时重建（避免打断输入）
        if (
          message.monitorId === activeMonitorId
          && displayAdvancedPanel && !displayAdvancedPanel.classList.contains('hidden')
          && !(triggerList && triggerList.contains(document.activeElement))
        ) {
          renderTriggerList();
        }
        break;
      }

      case 'sequenceSync': {
        // 任一视口修改顺序发送行后，扩展广播同步所有视口
        if (!message.monitorId || !Array.isArray(message.sequences)) { break; }
        const bucket = bucketFor(message.monitorId);
        bucket.sequences = normalizeSequences(message.sequences);
        if (
          message.monitorId === activeMonitorId
          && displayAdvancedPanel && !displayAdvancedPanel.classList.contains('hidden')
          && !(sequenceList && sequenceList.contains(document.activeElement))
        ) {
          renderSequenceList();
        }
        break;
      }

      case 'sequenceState': {
        // host 侧顺序发送运行状态（启停/断开自动停止）：所有视口按钮同步
        if (!message.monitorId) { break; }
        bucketFor(message.monitorId).sequenceRunning = !!message.running;
        if (message.monitorId === activeMonitorId) {
          syncSequenceLoopUi();
        }
        break;
      }

      case 'language': {
        // 语言设置变更：静态文案重刷 + 动态区域重建（高级面板/触发行/历史/快捷指令等）
        if (message.language !== 'zh-cn' && message.language !== 'en') { break; }
        if (panelLanguage === message.language) { break; }
        panelLanguage = message.language;
        document.documentElement.lang = message.language;
        applyStaticI18n();
        updateFreezeButton();
        updateConnectionButtons();
        updateSendPlaceholder();
        updateHistorySelect();
        renderQuickCommands();
        renderMonitors();
        updateSequenceRunButton();
        syncSequenceLoopUi();
        // 状态栏文字由 statusText 驱动；校验位缩写（None/Even/Odd/Mark/Space）保持英文原样
        const activeMetaInfo = monitors.find((m) => m.id === activeMonitorId);
        if (activeMetaInfo) { applyStatusText(bucketFor(activeMonitorId).statusText); }
        if (displayAdvancedPanel && !displayAdvancedPanel.classList.contains('hidden')) {
          renderTriggerList();
          renderSequenceList();
        }
        break;
      }

      case 'terminalState': {
        if (!message.monitorId || !message.state) { break; }
        // 只为当前显示的监视器保留实时行状态（其余监视器切回时由快照的 terminal 字段恢复）
        if (message.monitorId !== activeMonitorId) { break; }
        bucketFor(message.monitorId).terminal = message.state;
        scheduleRender(); // 大流量下终端快照频繁，rAF 合并到每帧一次
        break;
      }

      case 'clearScreen': {
        if (!message.monitorId) { break; }
        const bucket = bucketFor(message.monitorId);
        resetLogStore(bucket.log);
        // 仅当清屏发生在当前显示的监视器时才重建视图（否则只是静默清桶）
        if (message.monitorId === activeMonitorId) {
          renderLogArea(true);
        }
        break;
      }

      case 'appendError': {
        if (message.monitorId && message.message) {
          appendLogEntry(`[ERROR] ${message.message}`, 'echo', message.monitorId);
        }
        break;
      }

      case 'monitorsChanged': {
        if (!Array.isArray(message.monitors)) { break; }
        // 新监视器的桶补水（桶 config 为空 = 本窗从未见过，含本窗/他窗新建）：
        // 切换时配置表单显示它自己的配置（新建 = 默认配置），
        // 不沿用当前监视器的表单值（否则切走时还会把泄漏值存进新桶）
        for (const info of message.monitors) {
          if (info && info.config && !bucketFor(info.id).config) {
            bucketFor(info.id).config = info.config;
          }
        }
        // 另一窗口修改的触发/顺序/快捷指令规则随广播同步进桶；
        // 当前视口正在编辑的行暂不覆盖，防打断输入。"正在编辑"含两种状态：
        // 1. 焦点仍在行列表内；2. 防抖保存仍挂起（输入后 300ms 内焦点已移出——
        //    此时广播的规则快照早于未落盘的编辑，覆盖桶/重渲染 DOM 会让挂起的
        //    防抖把陈旧 DOM 存回去，用户最后几次输入静默丢失）
        // 挂起的防抖必属于当前监视器：所有监视器切换都先经 switchMonitor 的 flush
        const triggerEditPending = triggerSaveTimer !== null
          || !!triggerList?.contains(document.activeElement);
        const sequenceEditPending = sequenceSaveTimer !== null
          || !!sequenceList?.contains(document.activeElement);
        if (message.rules && typeof message.rules === 'object') {
          for (const [id, rules] of Object.entries(message.rules)) {
            const bucket = bucketFor(id);
            if (Array.isArray(rules.triggers)) {
              if (!(id === activeMonitorId && triggerEditPending)) {
                bucket.triggers = normalizeTriggers(rules.triggers);
              }
            }
            if (Array.isArray(rules.sequences)) {
              if (!(id === activeMonitorId && sequenceEditPending)) {
                bucket.sequences = normalizeSequences(rules.sequences);
              }
            }
            if (Array.isArray(rules.quickCommands)) {
              bucket.quickCommands = rules.quickCommands;
            }
          }
          if (activeMonitorId && message.rules[activeMonitorId] && qcScope !== 'shared') {
            renderQuickCommands();
            // 当前监视器的规则被另一窗口修改且本视口未在编辑：重建 DOM 对齐最新桶，
            // 避免旧 DOM 在下一次防抖保存时反向覆盖新规则
            if (
              displayAdvancedPanel && !displayAdvancedPanel.classList.contains('hidden')
              && !triggerEditPending
            ) { renderTriggerList(); }
            if (
              displayAdvancedPanel && !displayAdvancedPanel.classList.contains('hidden')
              && !sequenceEditPending
            ) { renderSequenceList(); }
          }
        }
        applyMonitors(message.monitors);
        pruneRemovedBuckets(message.monitors);
        break;
      }

      case 'periodicState': {
        // 宿主侧周期发送状态（启停/周期变化）广播：所有视口的勾选与数值一致
        if (!message.monitorId) { break; }
        const bucket = bucketFor(message.monitorId);
        bucket.periodic = {
          enabled: !!message.enabled,
          intervalMs: Math.max(10, Math.floor(message.intervalMs) || 1000),
        };
        if (message.monitorId === activeMonitorId) {
          if (optPeriodicSend && optPeriodicSend.checked !== bucket.periodic.enabled) {
            optPeriodicSend.checked = bucket.periodic.enabled;
          }
          if (periodicIntervalInput && document.activeElement !== periodicIntervalInput) {
            periodicIntervalInput.value = String(bucket.periodic.intervalMs);
          }
        }
        break;
      }

      case 'periodicTick': {
        // 宿主定时器的一拍：回显（时间戳已在发送时刻由宿主打点，跨进程不再偏移）
        const id = message.monitorId;
        if (!id || typeof message.text !== 'string') { break; }
        if (message.echo) {
          const payload = typeof message.payload === 'string' ? message.payload : message.text;
          const tsPrefix = typeof message.tsPrefix === 'string' ? message.tsPrefix : '';
          const body = message.hexSend
            ? `${tsPrefix}TX HEX>> ${normalizeHexInput(payload)}`
            : `${tsPrefix}TX>> ${payload}`;
          appendLogEntry(body, 'echo', id);
        }
        break;
      }

      case 'sendHistorySync': {
        // 另一视口/宿主更新了发送历史（内容变化时才重建下拉 DOM）
        if (!message.monitorId || !Array.isArray(message.history)) { break; }
        const bucket = bucketFor(message.monitorId);
        const changed = bucket.sendHistory.length !== message.history.length
          || bucket.sendHistory[0] !== message.history[0];
        bucket.sendHistory = message.history;
        if (changed && message.monitorId === activeMonitorId) { updateHistorySelect(); }
        break;
      }

      case 'autoSaveConfigSync': {
        // 任一视口修改自动保存配置后同步所有视口（按监视器分桶）
        if (!message.monitorId || !message.config || typeof message.config !== 'object') { break; }
        const bucket = bucketFor(message.monitorId);
        bucket.autoSave = message.config;
        if (message.monitorId === activeMonitorId) {
          renderAutoSaveSection();
        }
        break;
      }

      case 'autoSaveDirPicked': {
        // 文件夹选择结果：写入表单并上送配置（本视口发起，只回这个视口）
        if (message.monitorId !== activeMonitorId || typeof message.directory !== 'string') { break; }
        if (autoSaveDirInput) { autoSaveDirInput.value = message.directory; }
        collectAutoSaveConfig();
        break;
      }

      case 'monitorSnapshot': {
        // 宿主回放当前显示监视器已产生的日志与终端状态：两个视口显示一致。
        // 快速切换时旧监视器的在途快照直接丢弃（只保留当前显示的那一份日志）
        const id = message.monitorId;
        if (!id || id !== activeMonitorId) { break; }
        const bucket = bucketFor(id);
        const log = bucket.log;
        resetLogStore(log);
        const entries = Array.isArray(message.entries) ? message.entries : [];
        for (const entry of entries) {
          if (!entry || typeof entry.text !== 'string') { continue; }
          log.texts.push(entry.text);
          log.kinds.push(entry.kind === 'echo');
          log.bytes += utf8ByteLength(entry.text);
        }
        if (message.terminal && typeof message.terminal === 'object') {
          bucket.terminal = message.terminal;
        }
        renderLogArea(true);
        break;
      }

      case 'activateMonitor': {
        // 编辑器面板初始绑定的监视器（restoreState 后切换激活标签）；
        // restore 使面板开合沿用本视口 webview 恢复的 DOM 状态（而非默认模版）
        if (typeof message.monitorId === 'string' && message.monitorId) {
          switchMonitor(message.monitorId, { restore: true, force: true });
        }
        break;
      }

      case 'renameResult': {
        // 失败时在状态栏短暂提示，并恢复标签/标题行显示（失败不会触发 monitorsChanged）
        if (!message.ok) {
          if (message.error) { applyStatusText(message.error); }
          titleRenameActive = false;
          renderMonitors();
        }
        break;
      }

      case 'monitorLimitReached': {
        applyStatusText(message.message || 'Monitor limit reached');
        break;
      }

      case 'clearLog': {
        const id = message.monitorId || activeMonitorId;
        const bucket = bucketFor(id);
        resetLogStore(bucket.log);
        bucket.rxCount = 0;
        bucket.txCount = 0;
        // 实时行也属于日志显示内容：不带换行的 RX 不能残留
        bucket.terminal = { liveLine: '', buffer: '', caret: 0, deviceLine: null };
        if (id === activeMonitorId) {
          renderLogArea(true);
          if (rxCountEl) { rxCountEl.textContent = 'RX: 0'; }
          if (txCountEl) { txCountEl.textContent = 'TX: 0'; }
        }
        break;
      }

      case 'updateLogBuffer': {
        // 后台配置项 serialagent-plus.logBufferKB / logRenderLines 变化时由扩展推送
        if (typeof message.logBufferKB === 'number') {
          logBufferKB = Math.max(1, Math.min(10240, Math.floor(message.logBufferKB) || 1024));
        }
        if (typeof message.logRenderLines === 'number') {
          const lines = Math.floor(message.logRenderLines);
          logRenderLines = Number.isFinite(lines) && lines >= 0 ? Math.min(100000, lines) : 1000;
          scheduleRender(); // 上限变化立即生效
        }
        break;
      }

      case 'updateCounters': {
        const bucket = message.monitorId ? bucketFor(message.monitorId) : null;
        if (bucket) {
          bucket.rxCount = message.rx || 0;
          bucket.txCount = message.tx || 0;
        }
        if (!message.monitorId || message.monitorId === activeMonitorId) {
          if (rxCountEl) { rxCountEl.textContent = 'RX: ' + formatBytes(message.rx || 0); }
          if (txCountEl) { txCountEl.textContent = 'TX: ' + formatBytes(message.tx || 0); }
        }
        break;
      }

      case 'restoreState': {
        // 快捷指令维护模式与共用列表（per-monitor 模式忽略共用列表，各桶自带）
        if (message.quickCommandsScope === 'shared' || message.quickCommandsScope === 'per-monitor') {
          qcScope = message.quickCommandsScope;
        }
        if (Array.isArray(message.sharedQuickCommands)) {
          sharedQuickCommands = message.sharedQuickCommands;
        }
        if (Array.isArray(message.monitors) && message.monitors.length > 0) {
          // 每个监视器的配置与发送历史入桶
          for (const info of message.monitors) {
            const bucket = bucketFor(info.id);
            bucket.config = info.config || null;
            bucket.ui = info.ui || null;
            bucket.sendHistory = Array.isArray(info.sendHistory) ? info.sendHistory : [];
            bucket.triggers = normalizeTriggers(info.triggers);
            bucket.sequences = normalizeSequences(info.sequences);
            bucket.quickCommands = Array.isArray(info.quickCommands) ? info.quickCommands : [];
            if (info.connected) {
              bucket.connected = true;
              bucket.statusConnected = true;
              bucket.statusPort = info.port || '';
              bucket.statusBaud = info.baudRate || 0;
              bucket.statusParity = info.parity || 'none';
              bucket.statusText = `${bucket.statusPort} @ ${bucket.statusBaud} ${PARITY_LABELS[bucket.statusParity] ?? PARITY_LABELS.none}`;
            }
          }
          applyMonitors(message.monitors, { restore: true });
          pruneRemovedBuckets(message.monitors);
        }
        // 自动保存配置按监视器补水（restoreState 随 payload 下发）；只补给仍存在的监视器
        if (message.autoSave && typeof message.autoSave === 'object') {
          for (const [id, cfg] of Object.entries(message.autoSave)) {
            if (cfg && typeof cfg === 'object' && buckets[id]) { buckets[id].autoSave = cfg; }
          }
        }
        renderQuickCommands();
        if (message.options && typeof message.options === 'object') {
          applyUiOptions(message.options);
        }
        applyUiState(message.uiState || {});
        updateEmptyState();
        break;
      }

      case 'uiOptions': {
        applyUiOptions(message);
        break;
      }

    }
  });

  /** 应用后台 UI 行为开关（连接后自动收起配置抽屉等） */
  function applyUiOptions(options) {
    if (typeof options.collapseConfigOnConnect === 'boolean') {
      collapseConfigOnConnect = options.collapseConfigOnConnect;
    }
    if (typeof options.confirmDeleteMonitor === 'boolean') {
      confirmDeleteMonitor = options.confirmDeleteMonitor;
    }
  }

  // ---- 多监视器标签栏 ----
  // 编辑器面板视图（无标签栏）：不跟随新建切换激活标签，只在绑定监视器消失时回退
  const isPanelView = !!window.__isPanelView;
  // 本视口刚点击了"新建监视器"：monitorsChanged 到达时切换到第一个新 id 后清标志。
  // 其他来源的新 id（另一窗口创建）不打断当前编辑——自动切走会让用户后续输入
  // 静默写进别的监视器（触发行内容"串到其他监控器"的元凶）
  let selfCreatePending = false;

  function applyMonitors(nextMonitors, options) {
    const restore = !!(options && options.restore);
    const previousActiveId = activeMonitorId;
    const previousIds = new Set(monitors.map((m) => m.id));
    // 在替换前列表前记录激活标签的旧位置（删除后按原位钳制选邻居）
    const oldPos = [...monitors]
      .sort((a, b) => a.index - b.index)
      .findIndex((m) => m.id === previousActiveId);
    monitors = nextMonitors;

    if (!monitors.some((m) => m.id === activeMonitorId)) {
      // 激活监视器被删除（或首次恢复）：原位停留（钳制到新列表，删最右则落到新最右）。
      // force：activeMonitorId 即便恰好等于目标也必须完整切换（旧 UI 属于已删除的标签）
      const sortedNew = [...monitors].sort((a, b) => a.index - b.index);
      const targetPos = Math.max(0, Math.min(oldPos < 0 ? 0 : oldPos, sortedNew.length - 1));
      const targetId = (sortedNew[targetPos] || monitors[0]).id;
      switchMonitor(targetId, { restore, force: true });
    } else if (!restore && !isPanelView && selfCreatePending) {
      // 本视口主动新建：切换到第一个新监视器（另一窗口创建的不切换，避免打断编辑）
      const created = monitors.find((m) => !previousIds.has(m.id));
      if (created) {
        selfCreatePending = false;
        switchMonitor(created.id);
      } else {
        renderMonitors();
      }
    } else {
      renderMonitors();
    }
  }

  function switchMonitor(id, options) {
    const restore = !!(options && options.restore);
    const force = !!(options && options.force);
    if (!restore && !force && id === activeMonitorId) { return; }
    // 切换标签时放弃标题行未完成的重命名（输入框属于上一个监视器）
    titleRenameActive = false;
    // 保存当前发送框草稿与表单配置到旧桶
    const previousActiveId = activeMonitorId;
    if (activeMonitorId) {
      flushTriggerEdits(); // 防抖窗口内的触发编辑先落盘（此时 activeMonitorId 还是旧监视器）
      flushSequenceEdits(); // 顺序发送行同理
      const oldBucket = bucketFor(activeMonitorId);
      if (sendInput) { oldBucket.sendDraft = sendInput.value; }
      oldBucket.config = collectCurrentConfig();
    }
    // 每个视口只保留当前显示监视器的日志与实时行：切走后立即释放旧监视器的这份数据，
    // 切回时再向宿主重新请求历史快照（宿主只把日志定向推给正在显示它的视口）
    if (previousActiveId && previousActiveId !== id) {
      const oldBucket = bucketFor(previousActiveId);
      resetLogStore(oldBucket.log);
      oldBucket.terminal = { liveLine: '', buffer: '', caret: 0, deviceLine: null };
      oldBucket.snapshotRequested = false;
    }
    // 周期发送定时器在宿主侧跨标签继续跑；勾选状态由宿主 periodicState 广播到所有视口
    activeMonitorId = id;
    // 告知宿主本视口当前显示的监视器（宿主据此只推送这个监视器的日志）
    if (id) { vscode.postMessage({ type: 'setActiveMonitor', monitorId: id }); }
    const bucket = bucketFor(id);
    // 面板展开状态按监视器分桶：
    // - webview 重载恢复（restore）：以当前视口 DOM 为基准，沿用重载前的展开状态
    // - 新建监视器或本会话未访问过的监视器：默认模版（全部收起），不继承当前展开状态
    // - 已访问过的监视器：恢复该监视器自己的开合状态
    if (!bucket.panelsSeeded) {
      if (restore) {
        bucket.configDrawerOpen = !!configDrawer && !configDrawer.classList.contains('hidden');
        bucket.advancedOpen = !!displayAdvancedPanel && !displayAdvancedPanel.classList.contains('hidden');
        bucket.historyOpen = !!historyDropdown && historyDropdown.classList.contains('open');
        bucket.qcManageOpen = !!quickCommandEditor?.open;
      } else {
        bucket.configDrawerOpen = false;
        bucket.advancedOpen = false;
        bucket.historyOpen = false;
        bucket.qcManageOpen = false;
      }
      bucket.panelsSeeded = true;
    }
    setConfigDrawerOpen(bucket.configDrawerOpen);
    setAdvancedPanelOpen(bucket.advancedOpen);
    setHistoryOpen(bucket.historyOpen);
    if (quickCommandEditor) { quickCommandEditor.open = bucket.qcManageOpen; }
    // 首次恢复时不覆盖 restoreWebviewState 恢复的发送框内容（桶草稿为空则保持现状）
    if (sendInput && (bucket.sendDraft || !restore)) {
      sendInput.value = bucket.sendDraft || '';
    }
    // 表单切换为该监视器的配置；桶 config 缺失（广播丢失等异常）时用内置默认值
    // （空对象 → applyConfigToInputs 内部各字段默认），绝不继承当前监视器的表单值
    applyConfigToInputs(bucket.config || {});
    if (bucket.ui) {
      applyUiStateSync(bucket.ui); // 恢复该监视器上次的完整 UI 状态（含视图选项）
    } else {
      // 新建监视器（本窗/他窗创建，尚未有自己的 UI 状态）：应用默认 UI 状态，
      // 不继承上一个监视器的回显/自动滚动/HEX 发送/冻结/过滤（首次交互后才有自己的状态）
      applyUiStateSync(defaultUiState());
    }
    // 周期发送定时器在宿主侧跨标签继续跑；勾选/数值按桶内 periodic 状态恢复
    if (optPeriodicSend) { optPeriodicSend.checked = bucket.periodic.enabled; }
    if (periodicIntervalInput) { periodicIntervalInput.value = String(bucket.periodic.intervalMs || 1000); }
    // 快捷指令按监视器分桶：切换后重渲染；编辑表单属于旧监视器，重置避免跨桶误编辑
    renderQuickCommands();
    resetQuickCommandForm();
    if (statusDot) {
      statusDot.className = bucket.connected
        ? 'status-indicator status-connected'
        : 'status-indicator status-disconnected';
    }
    if (statusText) { applyStatusText(bucket.statusText); }
    if (rxCountEl) { rxCountEl.textContent = 'RX: ' + formatBytes(bucket.rxCount); }
    if (txCountEl) { txCountEl.textContent = 'TX: ' + formatBytes(bucket.txCount); }
    [portSelect, baudratePresetSelect, baudrateInput, databitsSelect, paritySelect, stopbitsSelect, flowControlSelect].forEach((element) => {
      if (element) { element.disabled = bucket.connected; }
    });
    updateConnectionButtons();
    updateHistorySelect();
    updateSendControlsDisabled();
    renderLogArea(true);
    renderMonitors();
    // 高级面板展开中：按新监视器的触发/顺序行重建，运行按钮随该监视器状态
    if (displayAdvancedPanel && !displayAdvancedPanel.classList.contains('hidden')) {
      renderTriggerList();
      renderSequenceList();
      renderAutoSaveSection();
    }
    updateSequenceRunButton();
    syncSequenceLoopUi();
    requestMonitorSnapshot(id);
    // 面板绑定关系持久化到 webview state：重启后由 WebviewPanelSerializer 恢复时读取
    saveState();
  }

  /** 首次查看某监视器时向宿主请求日志/终端快照（保证两个视口的日志区一致） */
  function requestMonitorSnapshot(id) {
    if (!id) { return; }
    const bucket = bucketFor(id);
    if (bucket.snapshotRequested) { return; }
    bucket.snapshotRequested = true;
    vscode.postMessage({ type: 'requestMonitorSnapshot', monitorId: id });
  }

  function renderMonitors() {
    if (!monitorTabs) { return; }
    monitorTabs.innerHTML = '';
    for (const meta of monitors) {
      const tab = document.createElement('button');
      tab.type = 'button';
      tab.className = 'monitor-tab' + (meta.id === activeMonitorId ? ' active' : '');
      tab.title = `${meta.index}=${meta.name}`;

      const dot = document.createElement('span');
      dot.className = 'status-indicator ' + (meta.connected ? 'status-connected' : 'status-disconnected');
      tab.appendChild(dot);

      const label = document.createElement('span');
      label.className = 'monitor-tab-label';
      label.textContent = `${meta.index}=${meta.name}`;
      tab.appendChild(label);

      // 仅剩一个监视器时不可删除（注册表最少保留 1 个）——不渲染删除按钮
      if (monitors.length > 1) {
        const close = document.createElement('button');
        close.type = 'button';
        close.className = 'monitor-tab-close';
        close.textContent = '\u00d7';
        close.title = t('tabDeleteTip');
        close.addEventListener('click', (event) => {
          event.stopPropagation();
          if (!confirmDeleteMonitor) {
            vscode.postMessage({ type: 'deleteMonitor', monitorId: meta.id });
            return;
          }
          showDeleteConfirm(meta, close);
        });
        tab.appendChild(close);
      }

      tab.addEventListener('click', () => {
        switchMonitor(meta.id);
      });
      tab.addEventListener('dblclick', () => {
        startTabRename(tab, meta);
      });
      monitorTabs.appendChild(tab);
    }
    updateTabsSlider();
    // 标题行与标签一致显示 `序号=名称`（序号不可改）；重命名编辑中不覆盖输入框
    if (monitorNameTitle) {
      if (titleRenameActive) {
        // 编辑中：保留 `序号=` + 输入框
      } else {
        const meta = activeMeta();
        monitorNameTitle.classList.remove('is-renaming');
        if (meta) {
          monitorNameTitle.textContent = `${meta.index}=${meta.name}`;
          monitorNameTitle.title = t('renameTip').replace('{0}', `${meta.index}=${meta.name}`);
        }
      }
    }
  }

    // ---- 删除监视器确认（confirmDeleteMonitor 开启时在 × 附近弹出，替代系统模态框）----
    let deleteConfirmPop = null;
    let deleteConfirmOutsideHandler = null;

    function hideDeleteConfirm() {
      if (deleteConfirmPop) {
        deleteConfirmPop.remove();
        deleteConfirmPop = null;
      }
      if (deleteConfirmOutsideHandler) {
        document.removeEventListener('mousedown', deleteConfirmOutsideHandler, true);
        document.removeEventListener('keydown', deleteConfirmOutsideHandler, true);
        deleteConfirmOutsideHandler = null;
      }
    }

    function showDeleteConfirm(meta, anchorBtn) {
      hideDeleteConfirm();
      const pop = document.createElement('div');
      pop.className = 'delete-confirm-pop';

      const label = document.createElement('div');
      label.className = 'delete-confirm-label';
      label.textContent = t('deleteConfirmQuestion').replace('{0}', `${meta.index}=${meta.name}`);
      label.title = t('deleteConfirmDetail');
      pop.appendChild(label);

      const actions = document.createElement('div');
      actions.className = 'delete-confirm-actions';
      const cancelBtn = document.createElement('button');
      cancelBtn.type = 'button';
      cancelBtn.className = 'btn-secondary btn-compact';
      cancelBtn.textContent = t('cancelAction');
      cancelBtn.addEventListener('click', () => { hideDeleteConfirm(); });
      const deleteBtn = document.createElement('button');
      deleteBtn.type = 'button';
      deleteBtn.className = 'btn-danger btn-compact';
      deleteBtn.textContent = t('deleteAction');
      deleteBtn.addEventListener('click', () => {
        hideDeleteConfirm();
        vscode.postMessage({ type: 'deleteMonitor', monitorId: meta.id });
      });
      actions.appendChild(cancelBtn);
      actions.appendChild(deleteBtn);
      pop.appendChild(actions);
      document.body.appendChild(pop);
      deleteConfirmPop = pop;

      // 定位在 × 按钮下方，越界时向内收（避免被面板边缘裁剪）
      const rect = anchorBtn.getBoundingClientRect();
      const popRect = pop.getBoundingClientRect();
      let left = rect.left + rect.width / 2 - popRect.width / 2;
      left = Math.max(4, Math.min(left, document.documentElement.clientWidth - popRect.width - 4));
      let top = rect.bottom + 4;
      if (top + popRect.height > document.documentElement.clientHeight - 4) {
        top = Math.max(4, rect.top - popRect.height - 4);
      }
      pop.style.left = `${Math.round(left)}px`;
      pop.style.top = `${Math.round(top)}px`;

      // 外部点击 / Esc 关闭（Delete 按钮自身的 click 不受捕获阶段拦截影响）
      deleteConfirmOutsideHandler = (event) => {
        if (event.type === 'keydown') {
          if (event.key === 'Escape') { hideDeleteConfirm(); }
          return;
        }
        if (pop.contains(event.target)) { return; }
        hideDeleteConfirm();
      };
      document.addEventListener('mousedown', deleteConfirmOutsideHandler, true);
      document.addEventListener('keydown', deleteConfirmOutsideHandler, true);
    }

  // 标签栏滚轮横向滚动（原生滚动条隐藏，顶部用自绘滑块）
  monitorTabs?.addEventListener('wheel', (event) => {
    if (monitorTabs.scrollWidth <= monitorTabs.clientWidth) { return; }
    event.preventDefault();
    monitorTabs.scrollLeft += event.deltaY !== 0 ? event.deltaY : event.deltaX;
  }, { passive: false });

  /** 自绘滑块：跟随滚动位置，可拖拽/点击跳转（VS Code 选项卡风格，无箭头） */
  function updateTabsSlider() {
    if (!monitorTabs || !monitorTabsSlider || !monitorTabsThumb) { return; }
    const overflow = monitorTabs.scrollWidth - monitorTabs.clientWidth;
    if (overflow <= 0) {
      monitorTabsSlider.classList.remove('visible');
      return;
    }
    monitorTabsSlider.classList.add('visible');
    const trackWidth = monitorTabsSlider.clientWidth;
    const thumbWidth = Math.max(24, (monitorTabs.clientWidth / monitorTabs.scrollWidth) * trackWidth);
    const maxLeft = Math.max(0, trackWidth - thumbWidth);
    const left = (monitorTabs.scrollLeft / overflow) * maxLeft;
    monitorTabsThumb.style.width = `${thumbWidth}px`;
    monitorTabsThumb.style.left = `${left}px`;
  }

  monitorTabs?.addEventListener('scroll', updateTabsSlider, { passive: true });
  window.addEventListener('resize', updateTabsSlider);

  if (monitorTabsSlider && monitorTabs) {
    let sliderDragging = false;
    const scrollBySlider = (clientX) => {
      const rect = monitorTabsSlider.getBoundingClientRect();
      const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
      monitorTabs.scrollLeft = ratio * (monitorTabs.scrollWidth - monitorTabs.clientWidth);
    };
    monitorTabsSlider.addEventListener('mousedown', (event) => {
      sliderDragging = true;
      monitorTabsSlider.classList.add('force-visible');
      if (monitorTabsThumb) { monitorTabsThumb.classList.add('dragging'); }
      scrollBySlider(event.clientX);
      event.preventDefault();
    });
    document.addEventListener('mousemove', (event) => {
      if (sliderDragging) { scrollBySlider(event.clientX); }
    });
    document.addEventListener('mouseup', () => {
      if (sliderDragging) {
        sliderDragging = false;
        monitorTabsSlider.classList.remove('force-visible');
        if (monitorTabsThumb) { monitorTabsThumb.classList.remove('dragging'); }
      }
    });
  }

  monitorAddBtn?.addEventListener('click', () => {
    selfCreatePending = true;
    // 创建被拒（达到上限等）时收不到 monitorsChanged：超时自动失效，避免误切换
    setTimeout(() => { selfCreatePending = false; }, 5000);
    vscode.postMessage({ type: 'addMonitor' });
  });

  // 将当前选定的监视器展开到编辑器区
  monitorExpandBtn?.addEventListener('click', () => {
    vscode.postMessage({ type: 'openMonitorInEditor', monitorId: activeMonitorId });
  });

  // 标题行双击重命名（与标签一致；`序号=` 前缀固定不可改）
  monitorNameTitle?.addEventListener('dblclick', () => {
    startTitleRename();
  });

  /** 提交重命名：未变化/为空只恢复显示；变化交给扩展广播（所有视口与标签页同步） */
  function submitRename(meta, value) {
    const next = String(value || '').trim();
    if (next && next !== meta.name) {
      vscode.postMessage({ type: 'renameMonitor', monitorId: meta.id, name: next });
      return;
    }
    renderMonitors();
  }

  /** 标题行内联重命名：仅编辑名称部分 */
  function startTitleRename() {
    const meta = activeMeta();
    if (!meta || !monitorNameTitle || titleRenameActive) { return; }

    titleRenameActive = true;
    monitorNameTitle.classList.add('is-renaming');
    monitorNameTitle.textContent = '';

    const index = document.createElement('span');
    index.className = 'monitor-title-index';
    index.textContent = `${meta.index}=`;

    const input = document.createElement('input');
    input.className = 'monitor-title-rename-input';
    input.type = 'text';
    input.value = meta.name;
    input.maxLength = 64;
    input.spellcheck = false;
    input.setAttribute('aria-label', 'Monitor name');

    monitorNameTitle.appendChild(index);
    monitorNameTitle.appendChild(input);
    input.focus();
    input.select();

    let settled = false;
    const close = () => {
      settled = true;
      titleRenameActive = false;
      monitorNameTitle.classList.remove('is-renaming');
      renderMonitors();
    };
    const finish = () => {
      if (settled) { return; }
      const value = input.value;
      close();
      submitRename(meta, value);
    };

    input.addEventListener('keydown', (event) => {
      event.stopPropagation();
      if (event.key === 'Enter') {
        event.preventDefault();
        finish();
      } else if (event.key === 'Escape') {
        event.preventDefault();
        if (!settled) { close(); }
      }
    });
    input.addEventListener('blur', finish);
  }

  /** 标签内联重命名：Enter 确认 / Esc 取消 / 失焦回退 */
  function startTabRename(tab, meta) {
    if (tab.querySelector('.monitor-tab-rename-input')) { return; }
    const label = tab.querySelector('.monitor-tab-label');
    if (!label) { return; }
    const input = document.createElement('input');
    input.className = 'monitor-tab-rename-input';
    input.type = 'text';
    input.value = meta.name;
    input.maxLength = 64;
    label.replaceWith(input);
    input.focus();
    input.select();

    const commit = () => {
      submitRename(meta, input.value);
    };

    input.addEventListener('keydown', (event) => {
      event.stopPropagation();
      if (event.key === 'Enter') {
        event.preventDefault();
        commit();
      } else if (event.key === 'Escape') {
        event.preventDefault();
        renderMonitors();
      }
    });
    input.addEventListener('blur', () => {
      commit();
    });
  }

  renderQuickCommands();
  updateHistorySelect();
  updateConnectionButtons();
  updateFreezeButton();
  updateEmptyState();
  updateSequenceRunButton();
  syncSequenceLoopUi();
  renderMonitors();

  // 消息监听已就绪：请求扩展补发初始状态（早于脚本就绪的 postMessage 会丢失，
  // 表现为重启后标签栏空白、快捷指令不显示）
  vscode.postMessage({ type: 'ready' });
})();
