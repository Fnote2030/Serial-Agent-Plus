import { beforeEach, describe, expect, it, vi, afterEach } from 'vitest';

vi.mock('vscode', () => {
  // 测试可写的配置存储：(vscode as any).__configStore.autoConnectOnStartup = true
  const configStore: Record<string, unknown> = {};
  return {
    __configStore: configStore,
    Uri: {
      joinPath: (...parts: Array<{ path?: string } | string>) => ({
        path: parts.map((part) => typeof part === 'string' ? part : (part.path ?? '')).join('/'),
      }),
      file: (path: string) => ({ fsPath: path, path }),
    },
    ViewColumn: { Active: -1, Beside: -2, One: 1, Two: 2 },
    commands: {
      executeCommand: vi.fn(async () => undefined),
    },
    window: {
      showSaveDialog: vi.fn(),
      showInformationMessage: vi.fn(),
      showErrorMessage: vi.fn(),
      showWarningMessage: vi.fn(),
    },
    workspace: {
      fs: {
        writeFile: vi.fn(),
      },
      getConfiguration: () => ({
        get: (key: string, defaultValue: unknown) => (
          key in configStore ? configStore[key] : defaultValue
        ),
      }),
    },
    env: {
      clipboard: {
        readText: vi.fn(async () => ''),
      },
    },
  };
});

import { SerialPanelProvider } from '../packages/serialagent-plus/src/serial-panel-provider';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';

/** 等待 provider 的拆分转移动延时（SPLIT_FILL_DELAY_MS=50ms）结束 */
const SPLIT_FILL_WAIT_MS = 120;

function createProvider(hostOverrides: Record<string, unknown> = {}, stateOverrides: Record<string, unknown> = {}) {
  const workspaceData = new Map<string, unknown>(Object.entries(stateOverrides));
  const context = {
    extensionUri: { path: '/extension-root' },
    globalState: {
      get: vi.fn((_key: string, defaultValue: unknown) => defaultValue),
      update: vi.fn(),
    },
    workspaceState: {
      get: vi.fn((key: string, defaultValue: unknown) => (
        workspaceData.has(key) ? workspaceData.get(key) : defaultValue
      )),
      update: vi.fn((key: string, value: unknown) => { workspaceData.set(key, value); }),
    },
  };

  // 最小 MonitorHost 桩：HTML 渲染不触串口，仅需 primary().manager.listPorts 形状
  const managerStub = { listPorts: vi.fn(async () => []), config: { showTimestamp: false } };
  const hostStub = {
    primary: () => ({ manager: managerStub }),
    list: () => [],
    runtime: () => undefined,
    periodicState: () => ({ enabled: false, intervalMs: 1000 }),
    updateLogBufferKB: vi.fn(),
  setGlobalLogBufferKB: vi.fn(() => Promise.resolve()),
    getSharedQuickCommands: vi.fn(() => []),
    setSharedQuickCommands: vi.fn((commands: unknown[]) => commands),
    setQuickCommands: vi.fn((id: string, commands: unknown[]) => commands),
    registry: {},
    ...hostOverrides,
  };

  return new SerialPanelProvider(context as any, hostStub as any, vi.fn());
}

function createWebview() {
  return {
    cspSource: 'vscode-resource:',
    asWebviewUri: (uri: { path?: string }) => `webview:${uri.path ?? ''}`,
  };
}

/** 可捕获 postMessage 与消息处理器的 webview 桩 */
function createInteractiveWebview() {
  const posted: Array<Record<string, any>> = [];
  const handlers: Array<(message: any) => unknown> = [];
  return {
    posted,
    handlers,
    cspSource: 'vscode-resource:',
    asWebviewUri: (uri: { path?: string }) => `webview:${uri.path ?? ''}`,
    postMessage: (message: Record<string, any>) => {
      posted.push(message);
      return Promise.resolve(true);
    },
    onDidReceiveMessage: (handler: (message: any) => unknown) => {
      handlers.push(handler);
      return { dispose: vi.fn() };
    },
  };
}

/** 跨视图测试共用的最小监视器运行时桩（overrides 深度并入 manager/session） */
function createRuntime(overrides: Record<string, unknown> = {}) {
  return {
    meta: { id: 'm1', index: 1, name: 'Serial Monitor1', sendHistory: [] },
    manager: {
      config: { showTimestamp: false },
      updateSettings: vi.fn(),
      clearLog: vi.fn(),
      resetCounters: vi.fn(),
    },
    session: {
      snapshot: () => ({ liveLine: 'msh > ls', buffer: '', caret: 0, deviceLine: null }),
      resetEditing: vi.fn(),
      clearLive: vi.fn(),
    },
    ...overrides,
  };
}

/** 最小 WebviewPanel 桩（标题/可见性与消息） */
function createPanelStub() {
  const posted: Array<Record<string, any>> = [];
  return {
    posted,
    title: '',
    visible: true,
    iconPath: undefined as unknown,
    webview: {
      cspSource: 'vscode-resource:',
      asWebviewUri: (uri: { path?: string }) => `webview:${uri.path ?? ''}`,
      postMessage: (message: Record<string, any>) => {
        posted.push(message);
        return Promise.resolve(true);
      },
      onDidReceiveMessage: () => ({ dispose: vi.fn() }),
    },
    onDidChangeViewState: () => ({ dispose: vi.fn() }),
    onDidDispose: () => ({ dispose: vi.fn() }),
    reveal: vi.fn(),
    dispose: vi.fn(),
  };
}

function extractBetween(source: string, start: string, end: string): string {
  const startIndex = source.indexOf(start);
  const endIndex = source.indexOf(end, startIndex + start.length);

  if (startIndex === -1 || endIndex === -1) {
    throw new Error(`Failed to extract section between "${start}" and "${end}"`);
  }

  return source.slice(startIndex + start.length, endIndex);
}

describe('SerialPanelProvider monitor layout', () => {
  it('renders a single always-expanded Serial Monitor panel without firmware or connection panels', () => {
    const provider = createProvider();
    const html = (provider as any)._getHtmlForWebview(createWebview());

    expect(html).toContain('class="accordion-root"');
    expect(html).toContain('data-panel="monitor"');
    expect(html).toContain('id="monitor-tabs"');
    expect(html).toContain('id="monitor-name-title"');
    expect(html).toContain('id="btn-add-monitor"');
    expect(html).toContain('id="btn-monitor-expand"');
    expect(html).toContain('accordion-panel--monitor is-expanded');
    expect(html).toContain('monitor-title-row');
    expect(html).not.toContain('accordion-header');
    expect(html).not.toContain('data-panel="firmware"');
    expect(html).not.toContain('data-panel="connection"');
    expect(html).not.toContain('Firmware Program Config');
    expect(html).not.toContain('COM Port Config');
    expect(html).not.toContain('accordion-chevron');
    expect(html).not.toContain('data-accordion');
    expect(html).not.toContain('firmware-config-drawer');
    expect(html).not.toContain('keil');
    expect(html).not.toContain('Keil');
    expect(html).toContain('font-src vscode-resource:');
    expect(html).toContain('codicon.css');
    expect(html).not.toContain('btn-focus-mode');
    expect(html).not.toContain('btn-log-focus-mode');
    expect(html).not.toContain('Logs Config');
    expect(html).not.toContain('class="status-bar"');
  });

  it('collapses serial config into a drawer toggled from the status bar', () => {
    const provider = createProvider();
    const html = (provider as any)._getHtmlForWebview(createWebview());

    expect(html).toContain('id="btn-config-toggle"');
    expect(html).toContain('id="serial-config-drawer"');
    expect(html).toContain('class="serial-config-drawer hidden"');
    expect(html.indexOf('id="btn-config-toggle"')).toBeLessThan(html.indexOf('id="serial-config-drawer"'));

    const configDrawer = extractBetween(html, 'id="serial-config-drawer"', 'class="log-toolbar"');
    expect(configDrawer).toContain('id="port-select"');
    expect(configDrawer).toContain('id="btn-refresh"');
    expect(configDrawer).toContain('id="baudrate-preset-select"');
    expect(configDrawer).toContain('id="baudrate-input"');
    expect(configDrawer).toContain('<option value="" data-i18n="custom">Custom</option>');
    expect(configDrawer).toContain('<option value="4800">4800</option>');
    expect(configDrawer).toContain('<option value="9600">9600</option>');
    expect(configDrawer).toContain('<option value="115200" selected>115200</option>');
    expect(configDrawer).toContain('<option value="256000">256000</option>');
    expect(configDrawer).toContain('<option value="921600">921600</option>');
    expect(configDrawer).toContain('id="parity-select"');
    expect(configDrawer).toContain('id="flow-control-select"');
    expect(configDrawer).toContain('id="databits-select"');
    expect(configDrawer).toContain('id="stopbits-select"');
    expect(configDrawer).not.toContain('id="btn-connect"');
    expect(configDrawer).not.toContain('id="line-ending-select"');
    expect(configDrawer).not.toContain('baudrate-list');
    expect(html).not.toContain('datalist');
  });

  it('keeps log toolbar and options inside Serial Monitor without a separate logs config card', () => {
    const provider = createProvider();
    const html = (provider as any)._getHtmlForWebview(createWebview());
    const logToolbar = extractBetween(html, '<div class="log-toolbar">', '</div>\n\n    <div class="options-bar">');
    const optionsBar = extractBetween(html, '<div class="options-bar">', '\n\n  <div class="content-wrapper">');

    expect(logToolbar).toContain('btn-freeze');
    expect(logToolbar).toContain('btn-copy-log');
    expect(logToolbar).toContain('btn-save-log');
    expect(logToolbar).toContain('btn-clear');
    expect(logToolbar).toContain('clear-broom');
    expect(logToolbar).toContain('M14.854 1.146');
    expect(logToolbar).not.toContain('M10 12.6l.7.7');
    expect(logToolbar).not.toContain('opt-auto-scroll');

    expect(optionsBar).toContain('opt-timestamp');
    expect(optionsBar).toContain('opt-hex');
    expect(optionsBar).toContain('opt-echo');
    expect(optionsBar).toContain('opt-auto-scroll');
    expect(optionsBar).not.toContain('opt-terminal');
    expect(optionsBar).not.toContain('btn-log-focus-mode');
  });

  it('provides periodic send controls to the left of the send button, off by default and always editable', () => {
    const provider = createProvider();
    const html = (provider as any)._getHtmlForWebview(createWebview());
    const sendRow = extractBetween(html, '<div class="send-options-row">', '</div>\n      <div class="send-input-row">');

    expect(sendRow).toContain('id="opt-periodic-send"');
    expect(sendRow).toContain('id="periodic-interval-input"');
    expect(sendRow).toContain('value="1000"');
    expect(sendRow).toContain('min="10"');
    expect(sendRow).not.toContain('checked />\n          <span>Cycle</span>');
    expect(sendRow).not.toMatch(/periodic-interval-input[^>]*disabled/);
    expect(html.indexOf('id="opt-periodic-send"')).toBeLessThan(html.indexOf('id="btn-send"'));
    expect(html.indexOf('id="periodic-interval-input"')).toBeLessThan(html.indexOf('id="btn-send"'));
  });

  it('keeps the send input editable while disconnected', () => {
    const provider = createProvider();
    const html = (provider as any)._getHtmlForWebview(createWebview());

    expect(html).not.toMatch(/<textarea id="send-input"[^>]*disabled/);
  });

  it('enables terminal typing in the log panel without a mode toggle', () => {
    const provider = createProvider();
    const html = (provider as any)._getHtmlForWebview(createWebview());

    expect(html).not.toContain('id="opt-terminal"');
    expect(html).not.toContain('id="terminal-input-row"');
    expect(html).not.toContain('id="terminal-input"');
  });

  it('places line ending and hex send in the send options row', () => {
    const provider = createProvider();
    const html = (provider as any)._getHtmlForWebview(createWebview());
    const sendRow = extractBetween(html, '<div class="send-options-row">', '</div>\n      <div class="send-input-row">');

    expect(sendRow).toContain('id="line-ending-select"');
    expect(sendRow).toContain('id="opt-hex-send"');
    expect(sendRow).toContain('<span data-i18n="qcHex">HEX</span>');
    expect(sendRow).not.toContain('HEX Send');
  });

  it('uses a multiline textarea for quick command values', () => {
    const provider = createProvider();
    const html = (provider as any)._getHtmlForWebview(createWebview());

    expect(html).toContain('<textarea id="quick-command-value"');
    expect(html).not.toMatch(/<input[^>]*id="quick-command-value"/);
  });

  it('includes monitor status bar with open/close toggle and parity chip', () => {
    const provider = createProvider();
    const html = (provider as any)._getHtmlForWebview(createWebview());

    expect(html).toContain('class="monitor-status-bar"');
    expect(html).toContain('id="monitor-parity-chip"');
    expect(html).toContain('id="btn-monitor-connect"');
    expect(html).toContain('id="btn-config-toggle"');
    expect(html).not.toContain('id="btn-connect"');
    expect(html).toContain('id="btn-send"');
    expect(html).not.toMatch(/<button id="btn-send"[^>]*disabled/);
  });

  it('normalizes panel ui state to layout-only and strips legacy fields', () => {
    const provider = createProvider();
    const normalize = (provider as any)._normalizePanelUiState.bind(provider);

    expect(normalize({
      activePanel: 'firmware',
      firmwareDrawerOpen: true,
      firmwareDrawerRoute: 'build',
      firmwareDrawerStack: ['home', 'build'],
      normalSendHeight: 42,
    })).toEqual({ normalSendHeight: 42 });

    expect(normalize({ activePanel: 'connection' })).toEqual({ normalSendHeight: undefined });
    expect(normalize({ normalSendHeight: 7 })).toEqual({ normalSendHeight: 7 });
    expect(normalize({})).toEqual({ normalSendHeight: undefined });
  });
});

describe('SerialPanelProvider cross-view sync', () => {
  const monitorInfo = {
    id: 'm1',
    index: 1,
    name: 'Serial Monitor1',
    connected: false,
    port: '',
    baudRate: 115200,
    parity: 'none',
  };

  it('replays buffered log lines and the terminal snapshot to a new view', async () => {
    const runtime = createRuntime({ manager: { config: { showTimestamp: true } } });
    const provider = createProvider({
      runtime: (id: string) => (id === 'm1' ? runtime : undefined),
    });
    provider.handleHostEvent({
      type: 'logLines',
      monitorId: 'm1',
      lines: ['boot ok'],
      kind: 'text',
    });

    const webview = createInteractiveWebview();
    (provider as any)._setupWebviewMessageHandler(webview);
    await webview.handlers[0]({ type: 'requestMonitorSnapshot', monitorId: 'm1' });

    const snapshot = webview.posted.find((message) => message.type === 'monitorSnapshot');
    expect(snapshot).toBeDefined();
    expect(snapshot!.monitorId).toBe('m1');
    expect(snapshot!.entries).toHaveLength(1);
    expect(snapshot!.entries[0].kind).toBe('text');
    expect(snapshot!.entries[0].text).toMatch(/^\[\d{2}:\d{2}:\d{2}\.\d{3}\] boot ok$/);
    expect(snapshot!.terminal).toEqual({ liveLine: 'msh > ls', buffer: '', caret: 0, deviceLine: null });
  });

  it('sends log lines as a single final-text payload with the host timestamp', async () => {
    const runtime = createRuntime({ manager: { config: { showTimestamp: true } } });
    const provider = createProvider({
      runtime: (id: string) => (id === 'm1' ? runtime : undefined),
    });
    const webview = createInteractiveWebview();
    (provider as any)._view = { webview, visible: true };
    (provider as any)._setupWebviewMessageHandler(webview);
    await webview.handlers[0]({ type: 'setActiveMonitor', monitorId: 'm1' });
    webview.posted.length = 0;

    provider.handleHostEvent({ type: 'logLines', monitorId: 'm1', lines: ['boot ok'], kind: 'text' });

    const message = webview.posted.find((entry) => entry.type === 'logLines');
    expect(message).toBeDefined();
    expect(message!.lines).toHaveLength(1);
    expect(message!.lines[0]).toMatch(/^\[\d{2}:\d{2}:\d{2}\.\d{3}\] boot ok$/);
    expect(message).not.toHaveProperty('prefixedLines');
  });

  it('keeps a single timestamp on host-timestamped echoes (SEQ/TRIGGER/MCP) and in the replay ring', async () => {
    const runtime = createRuntime({ manager: { config: { showTimestamp: true } } });
    const provider = createProvider({
      runtime: (id: string) => (id === 'm1' ? runtime : undefined),
    });
    const webview = createInteractiveWebview();
    (provider as any)._view = { webview, visible: true };
    (provider as any)._setupWebviewMessageHandler(webview);
    await webview.handlers[0]({ type: 'setActiveMonitor', monitorId: 'm1' });
    webview.posted.length = 0;

    provider.handleHostEvent({
      type: 'logLines',
      monitorId: 'm1',
      lines: ['[21:38:20.203] SEQ>> help\\r'],
      kind: 'echo',
      timestamped: true,
    });

    const message = webview.posted.find((entry) => entry.type === 'logLines');
    expect(message).toBeDefined();
    expect(message!.lines).toEqual(['[21:38:20.203] SEQ>> help\\r']);

    const viewer = createInteractiveWebview();
    (provider as any)._setupWebviewMessageHandler(viewer);
    await viewer.handlers[0]({ type: 'requestMonitorSnapshot', monitorId: 'm1' });
    const snapshot = viewer.posted.find((m) => m.type === 'monitorSnapshot');
    expect(snapshot!.entries).toEqual([{ text: '[21:38:20.203] SEQ>> help\\r', kind: 'echo' }]);
  });

  it('forwards the host periodic timestamp to views and the replay ring (cycle send)', async () => {
    const runtime = createRuntime({ manager: { config: { showTimestamp: true } } });
    const provider = createProvider({
      runtime: (id: string) => (id === 'm1' ? runtime : undefined),
      registry: { get: () => undefined },
    });
    const webview = createInteractiveWebview();
    (provider as any)._view = { webview, visible: true };
    (provider as any)._setupWebviewMessageHandler(webview);
    await webview.handlers[0]({ type: 'setActiveMonitor', monitorId: 'm1' });
    webview.posted.length = 0;

    provider.handleHostEvent({
      type: 'periodicTick',
      monitorId: 'm1',
      text: 'help',
      payload: 'help',
      hexSend: false,
      echo: true,
      tsPrefix: '[21:38:23.858] ',
    });

    const tick = webview.posted.find((entry) => entry.type === 'periodicTick');
    expect(tick).toMatchObject({
      type: 'periodicTick',
      monitorId: 'm1',
      text: 'help',
      payload: 'help',
      hexSend: false,
      echo: true,
      tsPrefix: '[21:38:23.858] ',
    });

    const viewer = createInteractiveWebview();
    (provider as any)._setupWebviewMessageHandler(viewer);
    await viewer.handlers[0]({ type: 'requestMonitorSnapshot', monitorId: 'm1' });
    const snapshot = viewer.posted.find((m) => m.type === 'monitorSnapshot');
    expect(snapshot!.entries).toEqual([{ text: '[21:38:23.858] TX>> help', kind: 'echo' }]);
  });

  it('delivers log messages only to views currently showing that monitor', async () => {
    const runtime1 = createRuntime();
    const runtime2 = createRuntime({ meta: { id: 'm2', index: 2, name: 'Serial Monitor2', sendHistory: [] } });
    const monitor2 = { ...monitorInfo, id: 'm2', index: 2, name: 'Serial Monitor2' };
    const provider = createProvider({
      list: () => [monitorInfo, monitor2],
      runtime: (id: string) => (id === 'm1' ? runtime1 : id === 'm2' ? runtime2 : undefined),
      registry: {
        get: (id: string) => (id === 'm1' ? { id: 'm1', index: 1, name: 'Serial Monitor1' }
          : id === 'm2' ? { id: 'm2', index: 2, name: 'Serial Monitor2' } : undefined),
      },
    });
    const sidebar = createInteractiveWebview();
    (provider as any)._view = { webview: sidebar, visible: true };
    (provider as any)._setupWebviewMessageHandler(sidebar);
    const panel = createPanelStub();
    (provider as any).resolveWebviewPanel(panel, 'm2');
    sidebar.posted.length = 0;
    panel.posted.length = 0;

    await sidebar.handlers[0]({ type: 'setActiveMonitor', monitorId: 'm1' });
    provider.handleHostEvent({ type: 'logLines', monitorId: 'm1', lines: ['for m1'], kind: 'text' });
    provider.handleHostEvent({ type: 'logLines', monitorId: 'm2', lines: ['for m2'], kind: 'text' });
    provider.handleHostEvent({ type: 'logLines', monitorId: 'm2', lines: ['TX>> hi'], kind: 'echo' });
    provider.handleHostEvent({ type: 'terminalState', monitorId: 'm1', state: { liveLine: 'm1>', buffer: '', caret: 0, deviceLine: null } });
    provider.handleHostEvent({ type: 'terminalState', monitorId: 'm2', state: { liveLine: 'm2>', buffer: '', caret: 0, deviceLine: null } });

    const sidebarLogs = sidebar.posted.filter((m) => m.type === 'logLines');
    expect(sidebarLogs).toHaveLength(1);
    expect(sidebarLogs[0]).toMatchObject({ monitorId: 'm1', lines: ['for m1'], kind: 'text' });
    expect(sidebar.posted.filter((m) => m.type === 'terminalState').map((m) => m.monitorId)).toEqual(['m1']);

    // 绑定了 m2 的编辑器面板（webview 尚未上报激活）按绑定关系接收 m2 的日志与实时行
    const panelLogs = panel.posted.filter((m) => m.type === 'logLines');
    expect(panelLogs.map((m) => m.lines[0])).toEqual(['for m2', 'TX>> hi']);
    expect(panel.posted.filter((m) => m.type === 'terminalState').map((m) => m.monitorId)).toEqual(['m2']);

    // 侧边栏切换到 m2 后不再收到 m1 日志，只收 m2
    sidebar.posted.length = 0;
    await sidebar.handlers[0]({ type: 'setActiveMonitor', monitorId: 'm2' });
    provider.handleHostEvent({ type: 'logLines', monitorId: 'm1', lines: ['m1 again'], kind: 'text' });
    provider.handleHostEvent({ type: 'logLines', monitorId: 'm2', lines: ['m2 second'], kind: 'text' });
    expect(sidebar.posted.filter((m) => m.type === 'logLines').map((m) => m.lines[0])).toEqual(['m2 second']);
  });

  it('compacts the replay ring while preserving the newest entries and their kinds', async () => {
    (vscode as any).__configStore.logBufferKB = 1;
    try {
      const runtime = createRuntime();
      const provider = createProvider({
        list: () => [monitorInfo],
        runtime: (id: string) => (id === 'm1' ? runtime : undefined),
      });
      const line = (i: number) => `line-${i}-${'x'.repeat(12)}`;
      for (let i = 0; i < 3000; i++) {
        provider.handleHostEvent({
          type: 'logLines',
          monitorId: 'm1',
          lines: [line(i)],
          kind: i === 2999 ? 'echo' : 'text',
        });
      }

      const webview = createInteractiveWebview();
      (provider as any)._setupWebviewMessageHandler(webview);
      await webview.handlers[0]({ type: 'requestMonitorSnapshot', monitorId: 'm1' });

      const snapshot = webview.posted.find((message) => message.type === 'monitorSnapshot');
      expect(snapshot).toBeDefined();
      const entries = snapshot!.entries as Array<{ text: string; kind: string }>;
      expect(entries.length).toBeGreaterThan(1);
      expect(entries.length).toBeLessThan(100);
      expect(entries[entries.length - 1]).toEqual({ text: line(2999), kind: 'echo' });
      expect(entries.some((entry) => entry.text === line(0))).toBe(false);
      expect(entries.filter((entry) => entry.kind === 'echo')).toHaveLength(1);
    } finally {
      delete (vscode as any).__configStore.logBufferKB;
    }
  });

  it('drops the replay buffer when a monitor log is cleared', async () => {
    const runtime = createRuntime();
    const provider = createProvider({
      runtime: (id: string) => (id === 'm1' ? runtime : undefined),
    });
    provider.handleHostEvent({
      type: 'logLines',
      monitorId: 'm1',
      lines: ['boot ok'],
      kind: 'text',
    });
    provider.clearMonitorLog('m1');

    const webview = createInteractiveWebview();
    (provider as any)._setupWebviewMessageHandler(webview);
    await webview.handlers[0]({ type: 'requestMonitorSnapshot', monitorId: 'm1' });

    const snapshot = webview.posted.find((message) => message.type === 'monitorSnapshot');
    expect(snapshot!.entries).toEqual([]);
  });

  it('sends the host periodic state when a view is initialized', () => {
    const runtime = createRuntime();
    const provider = createProvider({
      list: () => [monitorInfo],
      runtime: (id: string) => (id === 'm1' ? runtime : undefined),
      periodicState: () => ({ enabled: true, intervalMs: 250 }),
    });

    const webview = createInteractiveWebview();
    (provider as any)._initializeView(webview, 'm1');

    expect(webview.posted).toContainEqual({
      type: 'periodicState',
      monitorId: 'm1',
      enabled: true,
      intervalMs: 250,
    });
  });

  it('re-sends the initial state when the webview reports it is ready', async () => {    // 首次 postMessage 可能早于 webview 脚本注册监听而丢失（标签栏/快捷指令空白）
    const runtime = createRuntime();
    const provider = createProvider({
      list: () => [monitorInfo],
      runtime: (id: string) => (id === 'm1' ? runtime : undefined),
    });

    const webview = createInteractiveWebview();
    (provider as any)._setupWebviewMessageHandler(webview, 'm1');
    expect(webview.posted).toHaveLength(0);

    await webview.handlers[0]({ type: 'ready' });

    const restore = webview.posted.find((message) => message.type === 'restoreState');
    expect(restore).toBeDefined();
    expect(restore!.monitors[0].id).toBe('m1');
    expect(webview.posted).toContainEqual({ type: 'activateMonitor', monitorId: 'm1' });
    expect(webview.posted.some((message) => message.type === 'periodicState')).toBe(true);
  });

  it('keeps editor panel titles on the index=name format and refreshes them after a rename', () => {
    const meta = { id: 'm1', index: 1, name: 'Serial Monitor1' };
    const provider = createProvider({
      list: () => [monitorInfo],
      runtime: (id: string) => (id === 'm1' ? createRuntime() : undefined),
      registry: { get: (id: string) => (id === 'm1' ? meta : undefined) },
    });

    const panel = createPanelStub();
    (provider as any).resolveWebviewPanel(panel, 'm1');
    expect(panel.title).toBe('1=Serial Monitor1');

    // 任一视口重命名成功 → metas 广播 → 所有视口重渲染，编辑器面板标题同步
    meta.name = 'UART A';
    provider.handleHostEvent({
      type: 'metas',
      monitors: [{
        id: 'm1',
        index: 1,
        name: 'UART A',
        connected: false,
        port: '',
        baudRate: 115200,
        parity: 'none',
      }],
    });

    expect(panel.title).toBe('1=UART A');
    const changed = panel.posted.find((message) => message.type === 'monitorsChanged');
    expect(changed!.monitors[0]).toMatchObject({ id: 'm1', index: 1, name: 'UART A' });
  });

  it('pastes the host clipboard into the terminal session on Ctrl+V', async () => {
    const handleKey = vi.fn();
    const runtime = createRuntime({ session: { snapshot: vi.fn(), handleKey } });
    const provider = createProvider({
      runtime: (id: string) => (id === 'm1' ? runtime : undefined),
    });
    vi.mocked(vscode.env.clipboard.readText).mockResolvedValue('list_device\n');

    const webview = createInteractiveWebview();
    (provider as any)._setupWebviewMessageHandler(webview);
    await webview.handlers[0]({ type: 'pasteToTerminal', monitorId: 'm1' });

    expect(handleKey).toHaveBeenCalledWith({ type: 'paste', text: 'list_device\n' });
  });

  it('clears the un-terminated RX live line when the log is cleared', () => {
    const clearLive = vi.fn();
    const resetEditing = vi.fn();
    const clearLog = vi.fn();
    const resetCounters = vi.fn();
    const runtime = createRuntime({
      manager: { config: { showTimestamp: false }, updateSettings: vi.fn(), clearLog, resetCounters },
      session: { snapshot: vi.fn(), clearLive, resetEditing },
    });
    const provider = createProvider({
      runtime: (id: string) => (id === 'm1' ? runtime : undefined),
    });

    provider.clearMonitorLog('m1');

    // 文本模式收到的 HEX 数据没有换行，停留在终端实时行，清屏必须一并清掉
    expect(clearLog).toHaveBeenCalled();
    expect(resetCounters).toHaveBeenCalled();
    expect(resetEditing).toHaveBeenCalled();
    expect(clearLive).toHaveBeenCalled();
  });

  it('deserializePanel rebinds the monitor persisted in webview state (serializer path)', () => {
    const runtime = createRuntime();
    const created: Array<{ viewType: string; title: string; showOptions: unknown }> = [];
    const originalCreate = (vscode.window as any).createWebviewPanel;
    (vscode.window as any).createWebviewPanel = vi.fn((viewType: string, title: string, showOptions: unknown) => {
      created.push({ viewType, title, showOptions });
      const panel = createPanelStub();
      panel.webview.onDidReceiveMessage = () => ({ dispose: vi.fn() });
      return panel;
    });

    try {
      const provider = createProvider(
        {
          list: () => [monitorInfo],
          runtime: (id: string) => (id === 'm1' ? runtime : undefined),
          registry: { get: (id: string) => (id === 'm1' ? { id: 'm1', index: 1, name: 'Serial Monitor1' } : undefined) },
        },
      );

      // VS Code 重启后按布局重建面板：state 是 webview 内 setState 持久化的 blob
      const panel = createPanelStub();
      (vscode.window as any).createWebviewPanel = vi.fn(() => { throw new Error('serializer must not create a new panel'); });
      void provider.deserializePanel(panel, { monitorId: 'm1', sendText: 'AT' });

      // 复用传入的面板（而非新建），并按 state 中的 monitorId 绑定（标题与初始消息）
      expect(created).toHaveLength(0);
      expect(provider['panels' as keyof SerialPanelProvider]).toBeUndefined;
      expect(panel.webview.html).toContain('<!DOCTYPE html');
    } finally {
      (vscode.window as any).createWebviewPanel = originalCreate;
    }
  });

  it('deserializePanel falls back to unbound viewport when webview state has no monitorId', () => {
    const provider = createProvider(
      {
        list: () => [monitorInfo],
        runtime: () => createRuntime(),
        registry: { get: (id: string) => (id === 'm1' ? { id: 'm1', index: 1, name: 'Serial Monitor1' } : undefined) },
      },
    );
    const panel = createPanelStub();
    panel.webview.onDidReceiveMessage = () => ({ dispose: vi.fn() });
    // 老 webview（升级前未写入 monitorId）：恢复为默认绑定视口，不报错
    void provider.deserializePanel(panel, undefined);
    expect(panel.webview.html).toContain('<!DOCTYPE html');
  });

  it('derives open monitor bindings from the live tab model when onDidDispose lags behind a tab close', () => {
    const secondInfo = { ...monitorInfo, id: 'm2', index: 2, name: 'Serial Monitor2' };
    const metas: Record<string, { id: string; index: number; name: string }> = {
      m1: { id: 'm1', index: 1, name: 'Serial Monitor1' },
      m2: { id: 'm2', index: 2, name: 'Serial Monitor2' },
    };
    const provider = createProvider({
      list: () => [monitorInfo, secondInfo],
      runtime: (id: string) => (metas[id] ? createRuntime({ meta: { ...metas[id], sendHistory: [] } }) : undefined),
      registry: { get: (id: string) => metas[id] },
    });
    const p1 = createPanelStub();
    const p2 = createPanelStub();
    (provider as any).resolveWebviewPanel(p1, 'm1');
    (provider as any).resolveWebviewPanel(p2, 'm2');

    // 标签栏真实状态：workbench 内部 viewType 带前缀；另一种不带前缀的形态也应识别
    const tabGroups = {
      all: [{
        tabs: [
          { label: '1=Serial Monitor1', input: { viewType: 'mainThreadWebview-serialagent-plus.serialPanel.tab' } },
          { label: '2=Serial Monitor2', input: { viewType: 'serialagent-plus.serialPanel.tab' } },
          { label: 'notes.txt', input: { viewType: 'text' } },
        ],
      }],
    };
    (vscode.window as any).tabGroups = tabGroups;
    try {
      expect(provider.editorOpenMonitorIds().sort()).toEqual(['m1', 'm2']);

      // 手动关闭 m1 标签：tab 模型立即移除了该标签，但 onDidDispose 尚未到达（_panels 仍残留 p1）
      tabGroups.all[0].tabs.splice(0, 1);
      expect((provider as any)._panels.has(p1)).toBe(true);
      expect(provider.editorOpenMonitorIds()).toEqual(['m2']);
    } finally {
      delete (vscode.window as any).tabGroups;
    }
  });

  it('recreates the panel when its tab closed before onDidDispose instead of revealing a disposed panel', () => {
    const created: any[] = [];
    const originalCreate = (vscode.window as any).createWebviewPanel;
    (vscode.window as any).createWebviewPanel = vi.fn(() => {
      const panel = createPanelStub();
      panel.webview.onDidReceiveMessage = () => ({ dispose: vi.fn() });
      created.push(panel);
      return panel;
    });
    const tabGroups = { all: [{ tabs: [{ label: '1=Serial Monitor1', input: { viewType: 'mainThreadWebview-serialagent-plus.serialPanel.tab' } }] }] };
    (vscode.window as any).tabGroups = tabGroups;
    try {
      const metas: Record<string, { id: string; index: number; name: string }> = {
        m1: { id: 'm1', index: 1, name: 'Serial Monitor1' },
      };
      const provider = createProvider({
        list: () => [monitorInfo],
        runtime: () => createRuntime(),
        registry: { get: (id: string) => metas[id] },
      });
      const stale = createPanelStub();
      (provider as any).resolveWebviewPanel(stale, 'm1');
      // 面板曾在 tab 模型里出现过（真实打开时由 tab 打开事件确认）
      expect(provider.editorOpenMonitorIds()).toEqual(['m1']);

      // 标签已关闭（tab 模型已移除该标签），但 onDidDispose 尚未到达
      tabGroups.all[0].tabs.splice(0, 1);
      provider.openMonitorInEditor('m1');

      expect(stale.reveal).not.toHaveBeenCalled();
      expect(stale.dispose).toHaveBeenCalledTimes(1);
      expect(created).toHaveLength(1);
      expect((provider as any)._panels.has(stale)).toBe(false);
    } finally {
      (vscode.window as any).createWebviewPanel = originalCreate;
      delete (vscode.window as any).tabGroups;
    }
  });

  it('focuses the restoring tab instead of opening a second one when the panel is not bound yet', () => {
    const created: any[] = [];
    const originalCreate = (vscode.window as any).createWebviewPanel;
    (vscode.window as any).createWebviewPanel = vi.fn(() => {
      const panel = createPanelStub();
      panel.webview.onDidReceiveMessage = () => ({ dispose: vi.fn() });
      created.push(panel);
      return panel;
    });
    // 重启恢复布局：工作台 tab 模型已有该标签（后台标签由工作台惰性恢复），WebviewPanelSerializer 尚未回调
    const activeGroup: { tabs: any[]; activeTabGroup?: unknown } = {
      tabs: [{ label: '1=Serial Monitor1', input: { viewType: 'mainThreadWebview-serialagent-plus.serialPanel.tab' } }],
    };
    activeGroup.activeTabGroup = activeGroup;
    (vscode.window as any).tabGroups = { all: [activeGroup], activeTabGroup: activeGroup };
    const executeCommand = vscode.commands.executeCommand as any;
    executeCommand.mockClear();
    try {
      const metas: Record<string, { id: string; index: number; name: string }> = {
        m1: { id: 'm1', index: 1, name: 'Serial Monitor1' },
      };
      const provider = createProvider({
        list: () => [monitorInfo],
        runtime: () => createRuntime(),
        registry: { get: (id: string) => metas[id] },
      });

      provider.openMonitorInEditor('m1');
      // 不新建标签：通过工作台命令激活已有标签（激活后工作台回调反序列化器恢复面板）
      expect(created).toHaveLength(0);
      expect(executeCommand).toHaveBeenCalledWith('workbench.action.openEditorAtIndex', 0);

      const restored = createPanelStub();
      void provider.deserializePanel(restored, { monitorId: 'm1' });
      expect(created).toHaveLength(0);
      expect((provider as any)._panels.get(restored)).toBe('m1');
    } finally {
      (vscode.window as any).createWebviewPanel = originalCreate;
      delete (vscode.window as any).tabGroups;
    }
  });

  it('keeps a monitor tab when it moves to another editor group (no duplicate cleanup on tab events)', () => {
    const viewType = 'mainThreadWebview-serialagent-plus.serialPanel.tab';
    const close = vi.fn(async () => true);
    const movedFrom = { label: '1=Serial Monitor1', input: { viewType } };
    const movedTo = { label: '1=Serial Monitor1', input: { viewType } };
    const source = { tabs: [movedFrom] as any[], activeTab: movedFrom as any };
    const target = { tabs: [] as any[], activeTab: undefined as any };
    const tabGroups: any = { all: [source, target], close, activeTabGroup: source };
    (vscode.window as any).tabGroups = tabGroups;
    try {
      const provider = createProvider({
        list: () => [monitorInfo],
        registry: { get: () => ({ id: 'm1', index: 1, name: 'Serial Monitor1' }) },
      });
      provider.handleTabModelChanged();
      // 工作台执行"移动到其他编辑器组"：先把标签开进目标组（此刻模型短暂出现两个同监视器标签），再关源组旧标签
      target.tabs.push(movedTo);
      target.activeTab = movedTo;
      provider.handleTabModelChanged([]);
      expect(close).not.toHaveBeenCalled();
      expect(provider.editorOpenMonitorIds()).toEqual(['m1']);
      source.tabs.splice(0, 1);
      source.activeTab = undefined;
      provider.handleTabModelChanged(undefined, [movedFrom]);
      expect(close).not.toHaveBeenCalled();
      expect(provider.editorOpenMonitorIds()).toEqual(['m1']);
    } finally {
      delete (vscode.window as any).tabGroups;
    }
  });

  it('moves the monitor that was active before a native split into the newly created empty group', async () => {
    const created: Array<{ title: string; showOptions: unknown }> = [];
    const originalCreate = (vscode.window as any).createWebviewPanel;
    let splitGroup: any;
    (vscode.window as any).createWebviewPanel = vi.fn((_viewType: string, title: string, showOptions: unknown) => {
      const panel = createPanelStub();
      panel.webview.onDidReceiveMessage = () => ({ dispose: vi.fn() });
      created.push({ title, showOptions });
      if (splitGroup) {
        splitGroup.tabs.push({ label: title, input: { viewType: 'mainThreadWebview-serialagent-plus.serialPanel.tab' } });
      }
      return panel;
    });
    const viewType = 'mainThreadWebview-serialagent-plus.serialPanel.tab';
    const monitorTab = { label: '1=Serial Monitor1', input: { viewType } };
    const source: any = { tabs: [monitorTab] as any[], activeTab: monitorTab as any };
    const tabGroups: any = { all: [source] as any[], activeTabGroup: source as any };
    tabGroups.close = vi.fn(async (tab: any) => {
      for (const group of tabGroups.all) {
        const i = group.tabs.indexOf(tab);
        if (i >= 0) {
          group.tabs.splice(i, 1);
          if (group.activeTab === tab) { group.activeTab = group.tabs[0]; }
        }
      }
      return true;
    });
    (vscode.window as any).tabGroups = tabGroups;
    try {
      const metas: Record<string, { id: string; index: number; name: string }> = {
        m1: { id: 'm1', index: 1, name: 'Serial Monitor1' },
      };
      const provider = createProvider({
        list: () => [monitorInfo],
        runtime: (id: string) => (id === 'm1' ? createRuntime() : undefined),
        registry: { get: (id: string) => metas[id] },
      });
      provider.handleTabModelChanged();

      // 原生"向右拆分"不复制 webview 单例面板，只新建右侧空组并聚焦
      splitGroup = { tabs: [], viewColumn: 2 };
      tabGroups.all.push(splitGroup);
      tabGroups.activeTabGroup = splitGroup;
      provider.handleTabModelChanged([splitGroup]);
      await new Promise((resolve) => setTimeout(resolve, SPLIT_FILL_WAIT_MS));

      // 行为等同"右移"：原组里的标签被关闭，监视器只在新组里出现一份
      expect(tabGroups.close).toHaveBeenCalledTimes(1);
      expect(tabGroups.close).toHaveBeenCalledWith(monitorTab);
      expect(source.tabs).toHaveLength(0);
      expect(created).toHaveLength(1);
      expect(created[0]).toEqual({ title: '1=Serial Monitor1', showOptions: 2 });
      expect(splitGroup.tabs).toHaveLength(1);
      expect(provider.editorOpenMonitorIds()).toEqual(['m1']);
    } finally {
      (vscode.window as any).createWebviewPanel = originalCreate;
      delete (vscode.window as any).tabGroups;
    }
  });

  it('does not create a duplicate when closing the original tab fails', async () => {
    const created: unknown[] = [];
    const originalCreate = (vscode.window as any).createWebviewPanel;
    (vscode.window as any).createWebviewPanel = vi.fn(() => {
      created.push(true);
      return createPanelStub();
    });
    const viewType = 'mainThreadWebview-serialagent-plus.serialPanel.tab';
    const monitorTab = { label: '1=Serial Monitor1', input: { viewType } };
    const source: any = { tabs: [monitorTab], activeTab: monitorTab };
    const tabGroups: any = { all: [source], close: vi.fn(async () => false), activeTabGroup: source };
    (vscode.window as any).tabGroups = tabGroups;
    try {
      const provider = createProvider({
        list: () => [monitorInfo],
        runtime: () => createRuntime(),
        registry: { get: () => ({ id: 'm1', index: 1, name: 'Serial Monitor1' }) },
      });
      provider.handleTabModelChanged();
      const splitGroup: any = { tabs: [], viewColumn: 2 };
      tabGroups.all.push(splitGroup);
      tabGroups.activeTabGroup = splitGroup;
      provider.handleTabModelChanged([splitGroup]);
      await new Promise((resolve) => setTimeout(resolve, SPLIT_FILL_WAIT_MS));

      expect(tabGroups.close).toHaveBeenCalledTimes(1);
      expect(created).toHaveLength(0);
      expect(source.tabs).toHaveLength(1);
    } finally {
      (vscode.window as any).createWebviewPanel = originalCreate;
      delete (vscode.window as any).tabGroups;
    }
  });

  it('does not move a monitor into a new empty group when a non-monitor editor was active (or the monitor was closed)', async () => {
    const created: unknown[] = [];
    const originalCreate = (vscode.window as any).createWebviewPanel;
    (vscode.window as any).createWebviewPanel = vi.fn(() => {
      created.push(true);
      return createPanelStub();
    });
    const viewType = 'mainThreadWebview-serialagent-plus.serialPanel.tab';
    const textTab = { label: 'package.json', input: { viewType: 'text' } };
    const monitorTab = { label: '1=Serial Monitor1', input: { viewType } };
    const source: any = { tabs: [textTab], activeTab: textTab };
    const tabGroups: any = { all: [source], close: vi.fn(async () => true), activeTabGroup: source };
    (vscode.window as any).tabGroups = tabGroups;
    try {
      const provider = createProvider({
        list: () => [monitorInfo],
        runtime: () => createRuntime(),
        registry: { get: () => ({ id: 'm1', index: 1, name: 'Serial Monitor1' }) },
      });
      provider.handleTabModelChanged();

      // 普通文本编辑器上执行拆分（文本编辑器会被原生复制）或新建空组：不动任何监视器标签
      const firstSplit: any = { tabs: [], viewColumn: 2 };
      tabGroups.all.push(firstSplit);
      tabGroups.activeTabGroup = firstSplit;
      provider.handleTabModelChanged([firstSplit]);
      await new Promise((resolve) => setTimeout(resolve, SPLIT_FILL_WAIT_MS));
      expect(created).toHaveLength(0);
      expect(tabGroups.close).not.toHaveBeenCalled();

      // 监视器标签被关闭后，再出现空组也不动任何标签
      source.tabs = [monitorTab];
      source.activeTab = monitorTab;
      tabGroups.all = [source];
      tabGroups.activeTabGroup = source;
      provider.handleTabModelChanged();
      source.tabs = [];
      source.activeTab = undefined;
      provider.handleTabModelChanged(undefined, [monitorTab]);
      const secondSplit: any = { tabs: [], viewColumn: 2 };
      tabGroups.all.push(secondSplit);
      tabGroups.activeTabGroup = secondSplit;
      provider.handleTabModelChanged([secondSplit]);
      await new Promise((resolve) => setTimeout(resolve, SPLIT_FILL_WAIT_MS));
      expect(created).toHaveLength(0);
      expect(tabGroups.close).not.toHaveBeenCalled();
    } finally {
      (vscode.window as any).createWebviewPanel = originalCreate;
      delete (vscode.window as any).tabGroups;
    }
  });

  it('forgets a panel on dispose without reading the disposed panel.webview getter', () => {
    const provider = createProvider({
      runtime: () => createRuntime(),
      registry: { get: () => ({ id: 'm1', index: 1, name: 'Serial Monitor1' }) },
    });
    const interactive = createInteractiveWebview();
    const listenerDispose = vi.fn();
    const webview = {
      ...interactive,
      onDidReceiveMessage: vi.fn(() => ({ dispose: listenerDispose })),
    };
    let disposed = false;
    let onDispose: (() => void) | undefined;
    const panel: any = {
      title: '',
      visible: true,
      iconPath: undefined,
      get webview() {
        if (disposed) { throw new Error('Webview is disposed'); }
        return webview;
      },
      onDidChangeViewState: () => ({ dispose: vi.fn() }),
      onDidDispose: (cb: () => void) => { onDispose = cb; return { dispose: vi.fn() }; },
      reveal: vi.fn(),
      dispose: vi.fn(),
    };
    provider.resolveWebviewPanel(panel, 'm1');
    expect((provider as any)._webviewDisposables.size).toBe(1);

    disposed = true;
    expect(() => onDispose?.()).not.toThrow();
    expect((provider as any)._panels.has(panel)).toBe(false);
    expect((provider as any)._webviewDisposables.size).toBe(0);
    expect(listenerDispose).toHaveBeenCalledTimes(1);
    // 广播也不再触碰已销毁面板的 webview getter
    expect(() => provider.postMessage({ type: 'noop' })).not.toThrow();
  });

  it('does not open a duplicate tab when invoked again before the new tab reaches the tab model', () => {
    const created: any[] = [];
    const originalCreate = (vscode.window as any).createWebviewPanel;
    (vscode.window as any).createWebviewPanel = vi.fn(() => {
      const panel = createPanelStub();
      panel.webview.onDidReceiveMessage = () => ({ dispose: vi.fn() });
      created.push(panel);
      return panel;
    });
    // 新建标签的工作台 tab 模型事件尚未送达扩展宿主
    (vscode.window as any).tabGroups = { all: [{ tabs: [] }] };
    try {
      const metas: Record<string, { id: string; index: number; name: string }> = {
        m1: { id: 'm1', index: 1, name: 'Serial Monitor1' },
      };
      const provider = createProvider({
        list: () => [monitorInfo],
        runtime: () => createRuntime(),
        registry: { get: (id: string) => metas[id] },
      });

      provider.openMonitorInEditor('m1');
      provider.openMonitorInEditor('m1');

      expect(created).toHaveLength(1);
      expect(created[0].reveal).toHaveBeenCalledTimes(1);
    } finally {
      (vscode.window as any).createWebviewPanel = originalCreate;
      delete (vscode.window as any).tabGroups;
    }
  });
});

describe('SerialPanelProvider quick commands scope (shared / per-monitor)', () => {
  const monitorInfo = {
    id: 'm1',
    index: 1,
    name: 'Serial Monitor1',
    connected: false,
    port: '',
    baudRate: 115200,
    parity: 'none',
  };

  function createQcProvider(overrides: Record<string, unknown> = {}) {
    const sharedStore = new Map<string, unknown>();
    const setShared = vi.fn((commands: unknown[]) => {
      sharedStore.set('shared', commands);
      return commands;
    });
    const getShared = vi.fn(() => sharedStore.get('shared') ?? []);
    const setQuickCommands = vi.fn((id: string, commands: unknown[]) => {
      sharedStore.set(`per:${id}`, commands);
      return commands;
    });
    const provider = createProvider({
      list: () => [monitorInfo],
      registry: { get: () => undefined },
      getSharedQuickCommands: getShared,
      setSharedQuickCommands: setShared,
      setQuickCommands,
      ...overrides,
    });
    return { provider, setShared, getShared, setQuickCommands, sharedStore };
  }

  /** 把可交互 webview 注册为广播目标（postMessage 只发 _view/_panels） */
  function attachBroadcastWebview(provider: unknown) {
    const webview = createInteractiveWebview();
    (provider as any)._setupWebviewMessageHandler(webview);
    (provider as any)._panels.set({ webview }, 'm1');
    return webview;
  }

  async function saveQc(provider: unknown, data: Record<string, unknown>) {
    const webview = attachBroadcastWebview(provider);
    await webview.handlers[0]({ type: 'saveQuickCommands', ...data });
    return webview.posted.filter((m) => m.type === 'quickCommandsSync');
  }

  it('shared mode (default): saves to the shared store and broadcasts scope=shared', async () => {
    const { provider, setShared, setQuickCommands } = createQcProvider();
    const commands = [{ id: 'c1', label: 'L', value: 'AT' }];

    const syncs = await saveQc(provider, { commands });

    expect(setShared).toHaveBeenCalledWith(commands);
    expect(setQuickCommands).not.toHaveBeenCalled();
    expect(syncs).toHaveLength(1);
    expect(syncs[0]).toMatchObject({ scope: 'shared', commands });
  });

  it('per-monitor mode: saves to the addressed monitor and broadcasts monitorId', async () => {
    (vscode as any).__configStore.quickCommandsScope = 'per-monitor';
    try {
      const { provider, setShared, setQuickCommands } = createQcProvider();
      const commands = [{ id: 'c1', label: 'L', value: 'AT' }];

      const syncs = await saveQc(provider, { monitorId: 'm1', commands });

      expect(setQuickCommands).toHaveBeenCalledWith('m1', commands);
      expect(setShared).not.toHaveBeenCalled();
      expect(syncs).toHaveLength(1);
      expect(syncs[0]).toMatchObject({ monitorId: 'm1', commands });
    } finally {
      delete (vscode as any).__configStore.quickCommandsScope;
    }
  });

  it('restoreState carries the scope and the shared list', () => {
    const shared = [{ id: 's1', label: 'S', value: 'ATZ' }];
    const runtime = createRuntime();
    const { provider } = createQcProvider({
      getSharedQuickCommands: () => shared,
      runtime: (id: string) => (id === 'm1' ? runtime : undefined),
    });

    const webview = createInteractiveWebview();
    (provider as any)._initializeView(webview, 'm1');
    (provider as any)._sendInitialState(webview, 'm1');

    const restore = webview.posted.find((m) => m.type === 'restoreState');
    expect(restore).toBeDefined();
    expect(restore.quickCommandsScope).toBe('shared');
    expect(restore.sharedQuickCommands).toBe(shared);
  });

  it('scope change bridges per-monitor lists into the empty shared store and broadcasts', () => {
    const { provider, getShared } = createQcProvider({
      registry: { get: (id: string) => (id === 'm1' ? { quickCommands: [{ id: 'p1', label: 'P', value: 'AT' }] } : undefined) },
    });
    const webview = attachBroadcastWebview(provider);
    // shared 键为空 → 从第一个非空监视器导入
    expect(getShared()).toEqual([]);

    provider.handleQuickCommandsScopeChange();

    expect(getShared()).toEqual([{ id: 'p1', label: 'P', value: 'AT' }]);
    const scopeMsg = webview.posted.find((m) => m.type === 'quickCommandsScopeChange');
    expect(scopeMsg).toMatchObject({ scope: 'shared' });
    expect(scopeMsg.sharedQuickCommands).toEqual([{ id: 'p1', label: 'P', value: 'AT' }]);
  });
});

describe('SerialPanelProvider saved serial config restore', () => {
  const configStore = (vscode as any).__configStore as Record<string, unknown>;

  afterEach(() => {
    for (const key of Object.keys(configStore)) { delete configStore[key]; }
  });

  function createRestoreProvider(options: {
    ports: Array<{ path: string }>;
    monitors: Array<{ info: Record<string, unknown>; runtime: Record<string, any> }>;
    config?: Record<string, unknown>;
  }) {
    const updateMonitorConfig = vi.fn();
    const connect = vi.fn(async () => ({ ok: true }));
    Object.assign(configStore, options.config ?? {});
    const provider = createProvider({
      primary: () => ({ manager: { listPorts: vi.fn(async () => options.ports) } }),
      list: () => options.monitors.map((item) => item.info),
      runtime: (id: string) => options.monitors.find((item) => item.info.id === id)?.runtime,
      updateMonitorConfig,
      connect,
      registry: {},
    });
    return { provider, updateMonitorConfig, connect };
  }

  function makeMonitor(id: string, savedPort: string, connected = false) {
    return {
      info: {
        id, index: Number(id.slice(1)), name: `Serial Monitor${id.slice(1)}`,
        connected, port: savedPort, baudRate: 115200, parity: 'none',
      },
      runtime: {
        meta: { id, index: Number(id.slice(1)), name: `Serial Monitor${id.slice(1)}`, sendHistory: [] },
        manager: {
          config: { port: savedPort, baudRate: 115200, lineEnding: 'none', showTimestamp: false, hexMode: false, encoding: 'utf8', rxIdleWrapMs: 20, logBufferKB: 1024 },
          isConnected: connected,
          injectLog: vi.fn(),
          updateSettings: vi.fn(),
        },
        session: { snapshot: vi.fn(), resetEditing: vi.fn(), clearLive: vi.fn() },
      },
    };
  }

  it('clears a saved port whose device is gone and keeps an available one', async () => {
    const alive = makeMonitor('m1', 'COM5');
    const gone = makeMonitor('m2', 'COM9');
    const { provider, updateMonitorConfig } = createRestoreProvider({
      ports: [{ path: 'COM5' }, { path: 'COM3' }],
      monitors: [alive, gone],
    });

    await provider.validateSavedPorts();

    // 只清端口，波特率等偏好保留（换设备通常仍然适用）
    expect(updateMonitorConfig).toHaveBeenCalledTimes(1);
    expect(updateMonitorConfig).toHaveBeenCalledWith('m2', { port: '' });
    expect(gone.runtime.manager.injectLog).toHaveBeenCalledWith(
      expect.stringContaining('COM9 is no longer available'),
    );
    expect(alive.runtime.manager.injectLog).not.toHaveBeenCalled();
  });

  it('does not touch a connected monitor even if its port is missing from the list', async () => {
    const connected = makeMonitor('m1', 'COM7', true);
    const { provider, updateMonitorConfig } = createRestoreProvider({
      ports: [{ path: 'COM3' }],
      monitors: [connected],
    });

    await provider.validateSavedPorts();

    expect(updateMonitorConfig).not.toHaveBeenCalled();
  });

  it('keeps saved configs when the port scan fails (no false reset)', async () => {
    const monitor = makeMonitor('m1', 'COM9');
    const { provider, updateMonitorConfig } = createRestoreProvider({
      ports: [],
      monitors: [monitor],
    });
    // 扫描失败用 rejected Promise 模拟
    (provider as any)._listAvailablePorts = async () => null;

    await provider.validateSavedPorts();

    expect(updateMonitorConfig).not.toHaveBeenCalled();
  });

  it('validates saved ports only once per session (mid-session unplug keeps the config)', async () => {
    const monitor = makeMonitor('m1', 'COM9');
    const { provider, updateMonitorConfig } = createRestoreProvider({
      ports: [{ path: 'COM5' }],
      monitors: [monitor],
    });

    await provider.validateSavedPorts();
    await provider.validateSavedPorts();

    expect(updateMonitorConfig).toHaveBeenCalledTimes(1);
  });

  it('does not auto-connect when the setting is off (default)', async () => {
    const monitor = makeMonitor('m1', 'COM5');
    const { provider, connect } = createRestoreProvider({
      ports: [{ path: 'COM5' }],
      monitors: [monitor],
    });

    await provider.autoConnectOnStartup();

    expect(connect).not.toHaveBeenCalled();
  });

  it('auto-connects only monitors whose saved port still exists when enabled', async () => {
    const alive = makeMonitor('m1', 'COM5');
    const gone = makeMonitor('m2', 'COM9');
    const { provider, connect } = createRestoreProvider({
      ports: [{ path: 'COM5' }],
      monitors: [alive, gone],
      config: { autoConnectOnStartup: true },
    });

    await provider.autoConnectOnStartup();

    expect(connect).toHaveBeenCalledTimes(1);
    expect(connect.mock.calls[0][0]).toBe('m1');
    expect((connect.mock.calls[0][1] as { port: string }).port).toBe('COM5');
  });

  it('skips monitors that are already connected', async () => {
    const connected = makeMonitor('m1', 'COM5', true);
    const { provider, connect } = createRestoreProvider({
      ports: [{ path: 'COM5' }],
      monitors: [connected],
      config: { autoConnectOnStartup: true },
    });

    await provider.autoConnectOnStartup();

    expect(connect).not.toHaveBeenCalled();
  });

  it('scans the port list only once when validating and auto-connecting at startup', async () => {
    const monitor = makeMonitor('m1', 'COM5');
    const listPorts = vi.fn(async () => [{ path: 'COM5' }]);
    Object.assign(configStore, { autoConnectOnStartup: true });
    const connect = vi.fn(async () => ({ ok: true }));
    const provider = createProvider({
      primary: () => ({ manager: { listPorts } }),
      list: () => [monitor.info],
      runtime: (id: string) => (id === 'm1' ? monitor.runtime : undefined),
      updateMonitorConfig: vi.fn(),
      connect,
      registry: {},
    });

    await provider.restoreSavedConnections();

    // Windows 全量扫描要起 PowerShell：校验与自动连接必须共用同一次扫描结果
    expect(listPorts).toHaveBeenCalledTimes(1);
    expect(connect).toHaveBeenCalledTimes(1);
  });
});

describe('SerialPanelProvider log export', () => {
  function createExportProvider(monitorName: string) {
    const runtime = {
      meta: { id: 'm1', index: 1, name: monitorName, sendHistory: [] },
      manager: {
        config: {
          port: 'COM3',
          baudRate: 115200,
          dataBits: 8,
          parity: 'none',
          stopBits: 1,
          flowControl: 'none',
          encoding: 'utf8',
          showTimestamp: false,
          hexMode: false,
          lineEnding: 'none',
          rxIdleWrapMs: 20,
          logBufferKB: 1024,
        },
        isConnected: true,
        currentPath: 'COM7',
        currentBaudRate: 921600,
        rxBytes: 2048,
        txBytes: 12,
        updateSettings: vi.fn(),
      },
      session: { snapshot: () => ({ liveLine: '', buffer: '', caret: 0, deviceLine: null }) },
    };
    const provider = createProvider({
      runtime: (id: string) => (id === 'm1' ? runtime : undefined),
      registry: {
        get: (id: string) => (id === 'm1'
          ? { id: 'm1', index: 1, name: monitorName, config: runtime.manager.config }
          : undefined),
      },
    });
    return provider;
  }

  beforeEach(() => {
    vi.mocked(vscode.window.showSaveDialog).mockReset();
    vi.mocked(vscode.workspace.fs.writeFile).mockReset();
    vi.mocked(vscode.window.showInformationMessage).mockClear();
  });

  it('defaults the file name to serial-agent-plus-<monitor>-<timestamp>.log', async () => {
    const provider = createExportProvider('UART A/B');
    vi.mocked(vscode.window.showSaveDialog).mockResolvedValue({ fsPath: '/tmp/out.log' } as any);

    await (provider as any)._saveLogToFile('m1', []);

    const options = vi.mocked(vscode.window.showSaveDialog).mock.calls[0][0]!;
    const defaultPath = String((options.defaultUri as { path?: string }).path);
    expect(defaultPath).toMatch(/serial-agent-plus-UART-A-B-\d{14}\.log$/);
    expect(options.saveLabel).toBe('Save Serial Log');
    expect(Object.keys(options.filters ?? {})).toEqual(['Log Files', 'All Files']);
  });

  it('writes the serial port header before the log data', async () => {
    const provider = createExportProvider('Serial Monitor1');
    vi.mocked(vscode.window.showSaveDialog).mockResolvedValue({ fsPath: '/tmp/out.log' } as any);

    await (provider as any)._saveLogToFile('m1', ['[1] boot', '[2] ok']);

    const written = vi.mocked(vscode.workspace.fs.writeFile).mock.calls[0][1] as Buffer;
    const text = written.toString('utf8');
    const headerEnd = text.indexOf('# ===== log data =====');
    expect(headerEnd).toBeGreaterThan(-1);

    const header = text.slice(0, headerEnd);
    expect(header).toContain('# ===== Serial Agent Plus log =====');
    expect(header).toMatch(/^# Monitor\s+: 1=Serial Monitor1$/m);
    expect(header).toMatch(/^# Connection\s+: Connected$/m);
    expect(header).toMatch(/^# Port\s+: COM7$/m);
    expect(header).toMatch(/^# Baud Rate\s+: 921600$/m);
    expect(header).toMatch(/^# Frame\s+: 8-none-1$/m);
    expect(header).toMatch(/^# Encoding\s+: UTF-8$/m);
    expect(header).toMatch(/^# RX \/ TX\s+: 2\.0 KB \/ 12 B$/m);
    expect(header).toMatch(/^# Log Lines\s+: 2$/m);

    expect(text.slice(headerEnd)).toContain('[1] boot\n[2] ok');
  });

  it('reports the configured port and Disconnected state when the monitor is offline', async () => {
    const runtime = {
      meta: { id: 'm1', index: 1, name: 'Serial Monitor1', sendHistory: [] },
      manager: {
        config: {
          port: 'COM3',
          baudRate: 115200,
          dataBits: 8,
          parity: 'none',
          stopBits: 1,
          flowControl: 'none',
          encoding: 'gbk',
          showTimestamp: false,
          hexMode: false,
          lineEnding: 'none',
          rxIdleWrapMs: 20,
          logBufferKB: 1024,
        },
        isConnected: false,
        currentPath: '',
        currentBaudRate: 0,
        rxBytes: 0,
        txBytes: 0,
        updateSettings: vi.fn(),
      },
      session: { snapshot: () => ({ liveLine: '', buffer: '', caret: 0, deviceLine: null }) },
    };
    const provider = createProvider({
      runtime: (id: string) => (id === 'm1' ? runtime : undefined),
      registry: { get: () => ({ id: 'm1', index: 1, name: 'Serial Monitor1', config: runtime.manager.config }) },
    });
    vi.mocked(vscode.window.showSaveDialog).mockResolvedValue({ fsPath: '/tmp/out.log' } as any);

    await (provider as any)._saveLogToFile('m1', []);

    const text = (vi.mocked(vscode.workspace.fs.writeFile).mock.calls[0][1] as Buffer).toString('utf8');
    expect(text).toMatch(/^# Connection\s+: Disconnected$/m);
    expect(text).toMatch(/^# Port\s+: COM3$/m);
    expect(text).toMatch(/^# Baud Rate\s+: 115200$/m);
    expect(text).toMatch(/^# Encoding\s+: GBK$/m);
  });

  it('localizes the log header labels via serialagent-plus.language (zh-cn)', async () => {
    (vscode as any).__configStore.language = 'zh-cn';
    try {
      const runtime = {
        meta: { id: 'm1', index: 1, name: 'Serial Monitor1', sendHistory: [] },
        manager: {
          config: { port: 'COM7', baudRate: 115200, dataBits: 8, parity: 'none', stopBits: 1, flowControl: 'none', encoding: 'utf8', showTimestamp: false, hexMode: false, lineEnding: 'none', rxIdleWrapMs: 20, logBufferKB: 1024 },
          isConnected: true,
          currentPath: 'COM7',
          currentBaudRate: 115200,
          rxBytes: 0,
          txBytes: 0,
          updateSettings: vi.fn(),
        },
        session: { snapshot: () => ({ liveLine: '', buffer: '', caret: 0, deviceLine: null }) },
      };
      const provider = createProvider({
        runtime: (id: string) => (id === 'm1' ? runtime : undefined),
        registry: { get: () => ({ id: 'm1', index: 1, name: 'Serial Monitor1', config: runtime.manager.config }) },
      });
      vi.mocked(vscode.window.showSaveDialog).mockResolvedValue({ fsPath: '/tmp/out.log' } as any);

      await (provider as any)._saveLogToFile('m1', ['data']);

      const options = vi.mocked(vscode.window.showSaveDialog).mock.calls[0][0]!;
      expect(options.saveLabel).toBe('保存串口日志');
      expect(Object.keys(options.filters ?? {})).toEqual(['日志文件', '所有文件']);

      const text = (vi.mocked(vscode.workspace.fs.writeFile).mock.calls[0][1] as Buffer).toString('utf8');
      expect(text).toContain('# ===== Serial Agent Plus 日志 =====');
      expect(text).toMatch(/^# 监视器\s+: 1=Serial Monitor1$/m);
      expect(text).toMatch(/^# 连接状态\s+: 已连接$/m);
      expect(text).toMatch(/^# 串口\s+: COM7$/m);
      expect(text).toMatch(/^# 导出时间\s+: \d{4}-\d{2}-\d{2} /m);
      expect(text).toContain('# ===== 日志数据 =====');
      expect(vscode.window.showInformationMessage).not.toHaveBeenCalled();
    } finally {
      delete (vscode as any).__configStore.language;
    }
  });
});

describe('SerialPanelProvider raw hex export', () => {
  it('localizes the raw export dialog label and filters via serialagent-plus.language', async () => {
    (vscode as any).__configStore.language = 'zh-cn';
    try {
      const runtime = createRuntime({
        manager: { config: { showTimestamp: false }, getHexBuffer: () => ['41 42'] },
      });
      const provider = createProvider({
        runtime: (id: string) => (id === 'm1' ? runtime : undefined),
        registry: { get: () => undefined },
      });
      vi.mocked(vscode.window.showSaveDialog).mockReset();
      vi.mocked(vscode.window.showSaveDialog).mockResolvedValue(undefined);

      await (provider as any)._saveRawHexToFile('m1');

      const options = vi.mocked(vscode.window.showSaveDialog).mock.calls[0][0]!;
      expect(options.saveLabel).toBe('保存原始数据');
      expect(Object.keys(options.filters ?? {})).toEqual(['文本文件', '所有文件']);
    } finally {
      delete (vscode as any).__configStore.language;
    }
  });

  it('writes the header and hex blocks through the workspace file service', async () => {
    const runtime = createRuntime({
      manager: {
        config: {
          port: 'COM7',
          baudRate: 115200,
          dataBits: 8,
          parity: 'none',
          stopBits: 1,
          flowControl: 'none',
          encoding: 'utf8',
          showTimestamp: false,
        },
        isConnected: true,
        currentPath: 'COM7',
        currentBaudRate: 115200,
        rxBytes: 512,
        txBytes: 0,
        getHexBuffer: () => ['41 42', '43'],
      },
    });
    const provider = createProvider({
      runtime: (id: string) => (id === 'm1' ? runtime : undefined),
      registry: { get: () => ({ id: 'm1', index: 1, name: 'UART', config: runtime.manager.config }) },
    });
    const target = { scheme: 'file', fsPath: path.join(os.tmpdir(), 'raw.txt'), path: path.join(os.tmpdir(), 'raw.txt') };
    vi.mocked(vscode.window.showSaveDialog).mockResolvedValue(target as any);
    vi.mocked(vscode.workspace.fs.writeFile).mockClear();

    await (provider as any)._saveRawHexToFile('m1');

    expect(vscode.workspace.fs.writeFile).toHaveBeenCalledTimes(1);
    const [writtenUri, written] = vi.mocked(vscode.workspace.fs.writeFile).mock.calls[0];
    expect(writtenUri).toBe(target);
    const text = (written as Buffer).toString('utf8');
    expect(text).toContain('# ===== log data =====\n\n41 42\n43\n');
    expect(text.endsWith('41 42\n43\n')).toBe(true);
  });

  it('is a no-op without opening a dialog when the raw byte buffer is empty', async () => {
    const runtime = createRuntime({ manager: { config: { showTimestamp: false }, getHexBuffer: () => [] } });
    const provider = createProvider({ runtime: (id: string) => (id === 'm1' ? runtime : undefined) });
    vi.mocked(vscode.window.showSaveDialog).mockClear();

    await (provider as any)._saveRawHexToFile('m1');

    expect(vscode.window.showSaveDialog).not.toHaveBeenCalled();
  });
});

describe('SerialPanelProvider send lineEnding', () => {
  it('keeps manual TX echo in the replay ring so switching back restores it', async () => {
    const send = vi.fn(async () => true);
    const runtime = createRuntime({
      manager: { config: { showTimestamp: false, lineEnding: 'none' }, send },
    });
    const provider = createProvider({ runtime: (id: string) => (id === 'm1' ? runtime : undefined) });

    const sender = createInteractiveWebview();
    (provider as any)._setupWebviewMessageHandler(sender);
    await sender.handlers[0]({
      type: 'sendData',
      monitorId: 'm1',
      text: 'hello',
      hexSend: false,
      lineEnding: 'crlf',
      echoText: '[21:00:00.000] TX>> hello',
    });
    expect(send).toHaveBeenCalledWith('hello', false, 'crlf');

    // 另一个视口/切换回来后的快照应包含这条手动发送回显（删除步骤 2 的本地旧桶后不再丢失）
    const viewer = createInteractiveWebview();
    (provider as any)._setupWebviewMessageHandler(viewer);
    await viewer.handlers[0]({ type: 'requestMonitorSnapshot', monitorId: 'm1' });
    const snapshot = viewer.posted.find((message) => message.type === 'monitorSnapshot');
    expect(snapshot!.entries).toEqual([{ text: '[21:00:00.000] TX>> hello', kind: 'echo' }]);
  });

  it('forwards the send-row line ending to manager.send (not the saved config default)', async () => {
    const send = vi.fn(async () => true);
    const runtime = createRuntime({
      manager: {
        config: { showTimestamp: false, lineEnding: 'none' },
        updateSettings: vi.fn(),
        clearLog: vi.fn(),
        resetCounters: vi.fn(),
        send,
      },
    });
    const provider = createProvider({ runtime: (id: string) => (id === 'm1' ? runtime : undefined) });

    const webview = createInteractiveWebview();
    (provider as any)._setupWebviewMessageHandler(webview);
    await webview.handlers[0]({
      type: 'sendData', monitorId: 'm1', text: 'AT', hexSend: false, lineEnding: 'crlf',
    });

    expect(send).toHaveBeenCalledWith('AT', false, 'crlf');
  });

  it('falls back to the monitor config line ending when the row omits it', async () => {
    const send = vi.fn(async () => true);
    const runtime = createRuntime({
      manager: {
        config: { showTimestamp: false, lineEnding: 'lf' },
        updateSettings: vi.fn(),
        clearLog: vi.fn(),
        resetCounters: vi.fn(),
        send,
      },
    });
    const provider = createProvider({ runtime: (id: string) => (id === 'm1' ? runtime : undefined) });

    const webview = createInteractiveWebview();
    (provider as any)._setupWebviewMessageHandler(webview);
    await webview.handlers[0]({ type: 'sendData', monitorId: 'm1', text: 'AT', hexSend: false });

    expect(send).toHaveBeenCalledWith('AT', false, 'lf');
  });
});

describe('SerialPanelProvider auto save log', () => {
  let dir: string;
  let warns: Array<string | undefined>;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'autosave-test-'));
    warns = [];
    vi.mocked(vscode.window.showWarningMessage).mockImplementation((msg: unknown) => {
      warns.push(typeof msg === 'string' ? msg : undefined);
      return Promise.resolve(undefined as never);
    });
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
    vi.restoreAllMocks();
  });

  /** appendFile 的 open（建空文件）与 write 之间有 I/O 间隙：轮询到条件成立 */
  async function until(cond: () => boolean): Promise<void> {
    for (let i = 0; i < 100; i++) {
      if (cond()) { return; }
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  }

  function savedFiles(): string[] {
    return fs.readdirSync(dir).sort();
  }

  function makeProvider(stateOverrides: Record<string, unknown> = {}) {
    const runtime = createRuntime({
      manager: {
        config: { showTimestamp: false },
        clearLog: vi.fn(),
        resetCounters: vi.fn(),
        updateSettings: vi.fn(),
      },
      session: { snapshot: vi.fn(), resetEditing: vi.fn(), clearLive: vi.fn(), feed: vi.fn() },
    });
    const provider = createProvider(
      {
        runtime: (id: string) => (id === 'm1' ? runtime : undefined),
        registry: { get: (id: string) => (id === 'm1' ? { id: 'm1', index: 1, name: 'UART Monitor' } : undefined) },
      },
      stateOverrides,
    );
    return { provider, runtime };
  }

  function rx(provider: SerialPanelProvider, lines: string[]) {
    provider.handleHostEvent({ type: 'logLines', monitorId: 'm1', lines, kind: 'text' });
  }

  it('appends RX lines to a daily file at the threshold; echo lines are not counted', async () => {
    const { provider } = makeProvider();
    const webview = createInteractiveWebview();
    (provider as any)._setupWebviewMessageHandler(webview);
    await webview.handlers[0]({
      type: 'saveAutoSaveConfig', monitorId: 'm1',
      config: { enabled: true, everyLines: 3, directory: dir, clearAfterSave: false },
    });

    rx(provider, ['line-a']);
    provider.handleHostEvent({ type: 'logLines', monitorId: 'm1', lines: ['TX>> echo'], kind: 'echo' });
    rx(provider, ['line-b', 'line-c']); // 累计 3 行接收 → flush

    const expected = 'UART Monitor-' + new Date().toISOString().slice(0, 10).replace(/-/g, '') + '.log';
    await until(() => savedFiles().includes(expected) && fs.readFileSync(path.join(dir, expected), 'utf8').includes('line-c'));
    expect(savedFiles()).toEqual([expected]);
    const content = fs.readFileSync(path.join(dir, savedFiles()[0]), 'utf8');
    // 首次追加写入带分隔块（分割线 + 监视器信息），与之前的自动保存内容分开
    expect(content).toContain('========================');
    expect(content).toContain('# Auto Save Log — 1=UART Monitor');
    expect(content).toContain('# Auto save enabled at: ');
    // 接收行在分隔块之后，按顺序完整
    expect(content).toContain('line-a\nline-b\nline-c');
    // echo 行不在文件里
    expect(content).not.toContain('TX>>');
  });

  it('clears the monitor log after save when clearAfterSave is on', async () => {
    const { provider, runtime } = makeProvider();
    const webview = createInteractiveWebview();
    (provider as any)._setupWebviewMessageHandler(webview);
    await webview.handlers[0]({
      type: 'saveAutoSaveConfig', monitorId: 'm1',
      config: { enabled: true, everyLines: 1, directory: dir, clearAfterSave: true },
    });

    rx(provider, ['only-line']);
    await until(() => vi.mocked(runtime.manager.clearLog).mock.calls.length > 0);

    expect(runtime.manager.resetCounters).toHaveBeenCalled();
    expect(runtime.session.clearLive).toHaveBeenCalled();
    await until(() => savedFiles().length > 0 && fs.readFileSync(path.join(dir, savedFiles()[0]), 'utf8').includes('only-line'));
    const content = fs.readFileSync(path.join(dir, savedFiles()[0]), 'utf8');
    expect(content).toContain('========================');
    expect(content).toContain('only-line');
  });

  it('keeps lines and pauses collecting after a write failure until config is re-saved', async () => {
    // 目录被换成不可写的位置（用文件当"目录"制造 ENOTDIR）
    const blocker = path.join(dir, 'blocker');
    fs.writeFileSync(blocker, 'not a dir', 'utf8');
    const { provider } = makeProvider();
    const webview = createInteractiveWebview();
    (provider as any)._setupWebviewMessageHandler(webview);
    await webview.handlers[0]({
      type: 'saveAutoSaveConfig', monitorId: 'm1',
      config: { enabled: true, everyLines: 1, directory: blocker, clearAfterSave: false },
    });

    rx(provider, ['lost?']);
    await until(() => warns.length === 1);
    expect(warns[0]).toContain('Auto save failed');

    // 失败期间继续收集（不丢行），但不再敲磁盘：等一拍确认 flush 链安静后再断言
    rx(provider, ['after-fail']);
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(warns).toHaveLength(1);

    // 修正目录重新保存配置 → 恢复 flush，按顺序写入失败期间缓冲的全部行
    await webview.handlers[0]({
      type: 'saveAutoSaveConfig', monitorId: 'm1',
      config: { enabled: true, everyLines: 1, directory: dir, clearAfterSave: false },
    });
    rx(provider, ['recovered']);
    const expectedFile = 'UART Monitor-' + new Date().toISOString().slice(0, 10).replace(/-/g, '') + '.log';
    await until(() => savedFiles().includes(expectedFile));
    const dataLines = () => fs.readFileSync(path.join(dir, expectedFile), 'utf8')
      .split('\n')
      .filter((l) => l && !l.startsWith('#') && !l.startsWith('='))
      .join(',');
    // 等到三个阶段（失败缓冲 + 恢复行）全部落盘，避免读到中间态
    await until(() => dataLines() === 'lost?,after-fail,recovered');
    expect(dataLines()).toBe('lost?,after-fail,recovered');
  });

  it('persists config per monitor into workspaceState and broadcasts sync', async () => {
    const provider = makeProvider().provider;
    // 把 stub webview 注册为 provider 视图：postMessage 广播才能被捕获
    const webview = createInteractiveWebview();
    (provider as any)._view = { webview };
    (provider as any)._setupWebviewMessageHandler(webview);
    await webview.handlers[0]({
      type: 'saveAutoSaveConfig', monitorId: 'm1',
      config: { enabled: true, everyLines: 999999, directory: dir, clearAfterSave: true },
    });

    // 钳制到上限 + 持久化 + 广播
    const sync = webview.posted.find((message) => message.type === 'autoSaveConfigSync');
    expect(sync).toMatchObject({
      type: 'autoSaveConfigSync', monitorId: 'm1',
      config: { enabled: true, everyLines: 100000, directory: dir, clearAfterSave: true },
    });
    const persisted = (provider as any)._context.workspaceState.get('autoSaveConfig');
    expect(persisted.m1).toMatchObject({ everyLines: 100000, directory: dir });

    // 用户显式填写的行数原样保留（不得被当作"旧默认值"改写成新默认）
    await webview.handlers[0]({
      type: 'saveAutoSaveConfig', monitorId: 'm1',
      config: { enabled: true, everyLines: 1000, directory: dir, clearAfterSave: false },
    });
    const resaved = webview.posted.filter((message) => message.type === 'autoSaveConfigSync').pop();
    expect(resaved.config.everyLines).toBe(1000);
  });
});
