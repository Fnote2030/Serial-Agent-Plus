// 面板 i18n（纯函数 UMD 模块，webview 与扩展宿主共用）。
//
// serialagent-plus.language 设置：auto | zh-cn | en。
// auto 依据 VS Code 显示语言（vscode.env.language，默认跟随系统语言环境）解析；
// 显式 zh-cn/en 直接生效。表内缺键时回退英文，语言未知时回退英文。
(function (root) {
  var STRINGS = {
    en: {
      advancedTitle: 'Advanced',
      advancedTitleTip: 'Advanced display settings: Encoding, Trigger Send',
      encodingSection: 'Encoding',
      encodingTip: 'Text encoding for RX log decode and TX encode',
      triggerSection: 'Trigger Send',
      triggerHint: 'Received lines containing the trigger content fire a delayed reply. With HEX, both trigger and reply are parsed as hex bytes.',
      triggerAdd: '+ Add',
      triggerAddTip: 'Add a trigger row (max 20)',
      triggerClear: 'Clear',
      triggerClearTip: 'Delete all trigger rows',
      triggerEnabledTip: 'Enable this trigger rule',
      triggerHexTip: 'HEX mode: trigger and reply are parsed as hex bytes (e.g. 41 42)',
      triggerHexLabel: 'HEX',
      triggerMatchTip: 'Trigger content: received lines containing it fire this rule',
      triggerReplyTip: 'Reply content sent after the delay',
      triggerDelayTip: 'Delay before sending the reply (ms, 0 = immediate)',
      triggerDeleteTip: 'Delete this row',
      triggerMatchPh: 'Trigger text (contains match)',
      triggerReplyPh: 'Reply text',
      triggerMatchHexPh: 'Trigger HEX (e.g. 41 42)',
      triggerReplyHexPh: 'Reply HEX (e.g. 4F 4B)',
      deleteConfirmQuestion: 'Delete {0}?',
      deleteConfirmDetail: 'The monitor and its saved serial config will be removed.',
      deleteAction: 'Delete',
      cancelAction: 'Cancel',
      // options bar
      optTime: 'Time',
      optTimeTip: 'Show timestamp on each line',
      optHexRecv: 'HEX Recv',
      optHexRecvTip: 'HEX display mode (received data)',
      optWrap: 'Wrap',
      optWrapTip: 'HEX display: wrap into a new line when the inter-byte gap exceeds this many ms (text display always waits for CR/LF)',
      optEcho: 'Echo',
      optEchoTip: 'Echo sent data in log area',
      optAutoScroll: 'Auto Scroll',
      optAutoScrollTip: 'Follow the latest log lines automatically',
      // log toolbar / area
      searchPh: 'Search or filter logs',
      freeze: 'Freeze',
      resume: 'Resume',
      copy: 'Copy',
      save: 'Save',
      clearTip: 'Clear logs',
      emptyState: 'Waiting RX data...',
      resizeTip: 'Drag to resize',
      // status bar
      btnConfig: 'Config',
      configTip: 'Toggle serial port settings',
      connectTip: 'Toggle serial connection',
      connectOpen: 'Open',
      connectClose: 'Close',
      expandTip: 'Open this monitor in the editor area',
      rxTip: 'Received bytes',
      txTip: 'Sent bytes',
      // serial config drawer
      cfgPort: 'Port',
      cfgBaud: 'Baud',
      baudPresetTip: 'Common baud rates',
      baudTip: 'Custom baud rate',
      custom: 'Custom',
      cfgParity: 'Parity',
      cfgData: 'Data',
      cfgStop: 'Stop',
      cfgFlow: 'Flow',
      flowTip: 'Flow control',
      flowNone: 'None',
      flowXoffOnly: 'XOFF only',
      refreshTip: 'Refresh Ports',
      refreshOption: '-- Refresh --',
      noPorts: '-- No ports found --',
      selectPort: '-- Select port --',
      notAvailable: '(not available)',
      // send section
      hexSendTip: 'Send data as HEX bytes',
      endLabel: 'End',
      endTip: 'Line ending for send',
      endNone: 'None',
      historyToggle: '-- History --',
      noHistory: 'No history',
      historyDeleteTip: 'Delete this entry',
      cycle: 'Cycle',
      cycleTip: 'Periodically resend the current send box content',
      cycleIntervalTip: 'Periodic interval in ms (min 10)',
      send: 'Send',
      sendPh: 'Send data... (Ctrl+Enter to send)',
      sendHexPh: 'HEX: 41 42 0D 0A (Ctrl+Enter to send)',
      // quick commands
      qcManage: 'Manage Quick Commands',
      qcLabelPh: 'Label',
      qcValuePh: 'Command value',
      qcHexTip: 'Send the quick command as HEX bytes',
      qcHex: 'HEX',
      qcSave: 'Save',
      qcReset: 'Reset',
      qcEdit: 'Edit',
      qcDelete: 'Delete',
      qcText: 'Text',
      // monitor tabs
      tabDeleteTip: 'Delete this monitor',
      addMonitorTip: 'Add Serial Monitor (max 10)',
      renameTip: '{0} (double-click to rename)',
      // extension-host notifications
      notifyOneMonitor: 'At least one monitor must remain',
      notifyMonitorLimit: 'Monitor limit reached (10)',
      notifySelectPort: 'Please select a serial port first',
      notifyMonitorNotFound: 'Monitor not found',
      notifyScanFailed: 'Scan failed: {0}',
      // save-log header
      logHeaderTitle: '===== Serial Agent Plus log =====',
      logHeaderMonitor: 'Monitor',
      logHeaderConnection: 'Connection',
      logHeaderConnected: 'Connected',
      logHeaderDisconnected: 'Disconnected',
      logHeaderPort: 'Port',
      logHeaderBaudRate: 'Baud Rate',
      logHeaderBaudUnknown: '(unknown)',
      logHeaderFrame: 'Frame',
      logHeaderFrameUnknown: 'unknown',
      logHeaderFlowControl: 'Flow Control',
      logHeaderEncoding: 'Encoding',
      logHeaderRxTx: 'RX / TX',
      logHeaderExportedAt: 'Exported At',
      logHeaderLogLines: 'Log Lines',
      logHeaderLogData: '===== log data =====',
      logSaved: 'Log saved: {0}'
    },
    'zh-cn': {
      advancedTitle: '高级',
      advancedTitleTip: '高级显示设置：编码、触发发送',
      encodingSection: '编码',
      encodingTip: '接收日志解码与发送数据编码使用的文本编码',
      triggerSection: '触发发送',
      triggerHint: '接收行包含触发内容时，延时发送回复。勾选 HEX 后，触发与回复均按十六进制字节解析。',
      triggerAdd: '+ 新增',
      triggerAddTip: '新增一行触发规则（最多 20 行）',
      triggerClear: '全删',
      triggerClearTip: '删除全部触发规则行',
      triggerEnabledTip: '启用该触发规则',
      triggerHexTip: 'HEX 模式：触发与回复按十六进制字节解析（如 41 42）',
      triggerHexLabel: 'HEX',
      triggerMatchTip: '触发内容：接收行包含该内容时触发本行',
      triggerReplyTip: '延时后发送的回复内容',
      triggerDelayTip: '回复延时（毫秒，0 = 立即发送）',
      triggerDeleteTip: '删除该行',
      triggerMatchPh: '触发内容（包含匹配）',
      triggerReplyPh: '回复内容',
      triggerMatchHexPh: '触发 HEX（如 41 42）',
      triggerReplyHexPh: '回复 HEX（如 4F 4B）',
      deleteConfirmQuestion: '删除 {0}？',
      deleteConfirmDetail: '该监视器及其保存的串口配置将被移除。',
      deleteAction: '删除',
      cancelAction: '取消',
      // options bar
      optTime: '时间',
      optTimeTip: '在每行日志前显示时间戳',
      optHexRecv: 'HEX 接收',
      optHexRecvTip: '接收数据以 HEX 显示',
      optWrap: '换行',
      optWrapTip: 'HEX 显示：字节间隔超过该毫秒数时另起一行（文本显示始终等待 CR/LF）',
      optEcho: '回显',
      optEchoTip: '在日志区回显已发送的数据',
      optAutoScroll: '自动滚动',
      optAutoScrollTip: '自动跟随最新日志行',
      // log toolbar / area
      searchPh: '搜索或过滤日志',
      freeze: '冻结',
      resume: '恢复',
      copy: '复制',
      save: '保存',
      clearTip: '清空日志',
      emptyState: '等待接收数据...',
      resizeTip: '拖拽调整大小',
      // status bar
      btnConfig: '配置',
      configTip: '切换串口配置',
      connectTip: '连接 / 断开串口',
      connectOpen: '打开',
      connectClose: '关闭',
      expandTip: '在编辑器区打开该监视器',
      rxTip: '已接收字节',
      txTip: '已发送字节',
      // serial config drawer
      cfgPort: '串口',
      cfgBaud: '波特率',
      baudPresetTip: '常用波特率',
      baudTip: '自定义波特率',
      custom: '自定义',
      cfgParity: '校验',
      cfgData: '数据位',
      cfgStop: '停止位',
      cfgFlow: '流控',
      flowTip: '流控方式',
      flowNone: '无',
      flowXoffOnly: '仅 XOFF',
      refreshTip: '刷新串口列表',
      refreshOption: '-- 刷新 --',
      noPorts: '-- 未发现串口 --',
      selectPort: '-- 选择串口 --',
      notAvailable: '（不可用）',
      // send section
      hexSendTip: '以 HEX 字节发送数据',
      endLabel: '行尾',
      endTip: '发送时附加的行尾符',
      endNone: '无',
      historyToggle: '-- 历史 --',
      noHistory: '暂无历史',
      historyDeleteTip: '删除该条历史',
      cycle: '循环',
      cycleTip: '按周期重发发送框当前内容',
      cycleIntervalTip: '循环周期毫秒（最小 10）',
      send: '发送',
      sendPh: '发送数据...（Ctrl+Enter 发送）',
      sendHexPh: 'HEX: 41 42 0D 0A（Ctrl+Enter 发送）',
      // quick commands
      qcManage: '管理快捷指令',
      qcLabelPh: '名称',
      qcValuePh: '指令内容',
      qcHexTip: '以 HEX 字节发送该快捷指令',
      qcHex: 'HEX',
      qcSave: '保存',
      qcReset: '重置',
      qcEdit: '编辑',
      qcDelete: '删除',
      qcText: '文本',
      // monitor tabs
      tabDeleteTip: '删除该监视器',
      addMonitorTip: '新增串口监视器（最多 10 个）',
      renameTip: '{0}（双击重命名）',
      // extension-host notifications
      notifyOneMonitor: '至少需要保留一个监视器',
      notifyMonitorLimit: '监视器数量已达上限（10）',
      notifySelectPort: '请先选择串口',
      notifyMonitorNotFound: '找不到该监视器',
      notifyScanFailed: '扫描串口失败：{0}',
      // save-log header
      logHeaderTitle: '===== Serial Agent Plus 日志 =====',
      logHeaderMonitor: '监视器',
      logHeaderConnection: '连接状态',
      logHeaderConnected: '已连接',
      logHeaderDisconnected: '未连接',
      logHeaderPort: '串口',
      logHeaderBaudRate: '波特率',
      logHeaderBaudUnknown: '（未知）',
      logHeaderFrame: '帧格式',
      logHeaderFrameUnknown: '未知',
      logHeaderFlowControl: '流控',
      logHeaderEncoding: '编码',
      logHeaderRxTx: '接收 / 发送',
      logHeaderExportedAt: '导出时间',
      logHeaderLogLines: '日志行数',
      logHeaderLogData: '===== 日志数据 =====',
      logSaved: '日志已保存：{0}'
    }
  };

  /**
   * @param {string} setting serialagent-plus.language 配置值（auto | zh-cn | en）
   * @param {string | undefined} envLanguage VS Code 显示语言（vscode.env.language）
   * @returns {'zh-cn' | 'en'} 实际生效语言
   */
  function resolveLanguage(setting, envLanguage) {
    if (setting === 'zh-cn' || setting === 'en') { return setting; }
    var lang = String(envLanguage || '').toLowerCase();
    return lang.indexOf('zh') === 0 ? 'zh-cn' : 'en';
  }

  /** @returns {string} 对应语言的文案；缺键回退英文，再缺返回键名 */
  function t(lang, key) {
    var table = STRINGS[lang] || STRINGS.en;
    if (Object.prototype.hasOwnProperty.call(table, key)) { return table[key]; }
    if (Object.prototype.hasOwnProperty.call(STRINGS.en, key)) { return STRINGS.en[key]; }
    return key;
  }

  var api = { STRINGS: STRINGS, resolveLanguage: resolveLanguage, t: t };
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  }
  root.PanelI18n = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
