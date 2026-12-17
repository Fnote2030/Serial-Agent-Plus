// 回归：字节淘汰进行中的增量渲染不得吞掉新行（长行消失 bug）
// 场景：日志桶达到 logBufferKB 上限后，新行（尤其大字节长行）持续到达——
// 每次到达都会淘汰若干旧行。旧实现用"consumed - entries.length"的净差推算
// 淘汰量，新增与淘汰同帧交织时新行被吞（DOM 只裁不增 → 逐步归零），
// 表现为"大流量后长行不渲染、解冻瞬间完整、随后又只剩短行"
import { describe, expect, it, vi } from 'vitest';
import { JSDOM } from 'jsdom';
import * as fs from 'fs';
import * as path from 'path';

function buildWebview() {
  const html = `<!DOCTYPE html><html><body>
  <div id="monitor-tabs"></div><span id="monitor-name-title">1=Serial Monitor1</span>
  <div id="log-area"></div><div id="log-empty-state" class="hidden"></div>
  <input id="log-search" type="text" />
  <input id="opt-auto-scroll" type="checkbox" checked /><input id="opt-echo" type="checkbox" checked />
  <input id="opt-hex" type="checkbox" /><input id="opt-timestamp" type="checkbox" checked />
  <input id="opt-hex-send" type="checkbox" /><input id="opt-periodic-send" type="checkbox" />
  <input id="periodic-interval-input" type="number" /><input id="send-input" type="text" />
  <select id="line-ending-select"><option>crlf</option></select><select id="encoding-select"><option>utf8</option></select>
  <select id="port-select"></select><input id="baudrate-input" type="number" />
  <select id="databits-select"><option>8</option></select><select id="parity-select"><option>none</option></select>
  <select id="stopbits-select"><option>1</option></select><select id="flow-control-select"><option>none</option></select>
  <input id="rx-idle-wrap-input" type="number" />
  <div id="quick-command-bar"></div><div id="quick-command-list"></div><div id="quick-command-manage-list"></div>
  <details id="quick-command-editor"></details><input id="quick-command-label-input" type="text" />
  <input id="quick-command-value-input" type="text" /><input id="quick-command-hex" type="checkbox" />
  <button id="btn-quick-command-save"></button><button id="btn-quick-command-reset"></button>
  <div id="serial-config-drawer" class="hidden"></div><div id="display-advanced-panel" class="hidden"></div>
  <button id="btn-advanced-display"></button><div id="trigger-list"></div><div id="sequence-list"></div>
  <button id="btn-add-monitor"></button><div id="status-text"></div><div id="rx-count"></div><div id="tx-count"></div>
  <span id="status-dot"></span><div id="send-section"></div>
  <button id="btn-copy-log"></button><button id="btn-copy-log-more"></button>
  <div id="copy-log-menu" class="copy-log-menu hidden"><button id="btn-copy-all"></button><button id="btn-copy-visible"></button></div>
  <button id="btn-save-log"></button><button id="btn-save-log-more"></button>
  <div id="save-log-menu" class="copy-log-menu hidden"><button id="btn-save-all"></button><button id="btn-save-visible"></button></div>
  </body></html>`;
  const dom = new JSDOM(html, { runScripts: 'outside-only', url: 'https://example.invalid/' });
  const { window } = dom;
  window.requestAnimationFrame = (cb) => { cb(); return 0; };
  window.cancelAnimationFrame = () => {};
  window.__isPanelView = false;
  const posted: Array<Record<string, unknown>> = [];
  window.acquireVsCodeApi = () => ({ postMessage: (m: Record<string, unknown>) => { posted.push(m); }, getState: () => ({}), setState: () => {} });
  const mediaDir = path.resolve(__dirname, '..', 'packages', 'serialagent-plus', 'media');
  for (const name of ['hex-format.js', 'i18n.js', 'main.js']) {
    new window.Function(fs.readFileSync(path.join(mediaDir, name), 'utf8'))();
  }
  const dispatch = (data: Record<string, unknown>) => {
    const e = new window.Event('message');
    e.data = data;
    window.dispatchEvent(e);
  };
  return { window, dispatch, posted };
}

describe('webview incremental render under byte eviction (logBufferKB cap)', () => {
  it('appends new rows (incl. long lines) while eviction is active', () => {
    const { window, dispatch } = buildWebview();
    const CFG = { port: 'COM8', baudRate: 115200, dataBits: 8, parity: 'none', stopBits: 1, flowControl: 'none', lineEnding: 'crlf', showTimestamp: true, hexMode: false, encoding: 'utf8', rxIdleWrapMs: 20 };
    dispatch({ type: 'restoreState', monitors: [{ id: 'm1', index: 1, name: 'M1', config: CFG, sendHistory: [], triggers: [], sequences: [], quickCommands: [], connected: false, ui: null }], serialProfiles: [], quickCommandsScope: 'shared', sharedQuickCommands: [], uiState: {}, options: {} });
    dispatch({ type: 'updateLogBuffer', logBufferKB: 1, logRenderLines: 1000 });
    dispatch({ type: 'activateMonitor', monitorId: 'm1' });

    // 短行填满 1MB（每行 ~55B → ~19000 行，触发持续淘汰）
    const SHORT = 'I (31) boot.esp32s3: SPI Mode : DIO 0123456789 0123456789';
    for (let i = 0; i < 19500; i++) {
      dispatch({ type: 'logLines', monitorId: 'm1', lines: [`${SHORT} ${i}`], kind: 'text' });
    }
    // 淘汰进行中混合追加：每对 = 1 短 + 1 长行（长行 ~460B，每条淘汰 ~8 短行）
    const LONG = (n: number) => `E (${n}) wifi: very long diagnostic line ` + 'Y'.repeat(400);
    for (let i = 0; i < 200; i++) {
      dispatch({ type: 'logLines', monitorId: 'm1', lines: [`${SHORT} tail ${i}`], kind: 'text' });
      dispatch({ type: 'logLines', monitorId: 'm1', lines: [`${LONG(i)} seq`], kind: 'text' });
    }

    const cont = window.document.getElementById('log-area')?.querySelector('div');
    expect(cont).toBeTruthy();
    const rows = [...(cont as HTMLElement).children].map((r) => (r as HTMLElement).textContent || '');
    // DOM 数量稳定在 cap 附近（旧 bug：递减归零）
    expect(rows.length).toBeGreaterThanOrEqual(900);
    // 长行全部被渲染（旧 bug：长行完全不出现——这正是"长行不渲染"的根因）
    const longRows = rows.filter((t) => t.includes('very long diagnostic'));
    expect(longRows.length).toBeGreaterThanOrEqual(190);
    // 最新行在 DOM 尾部（追加方向正确）
    expect(rows[rows.length - 1]).toContain('very long diagnostic');
  });

  it('keeps DOM count at cap during pure eviction (short lines only)', () => {
    const { window, dispatch } = buildWebview();
    const CFG = { port: 'COM8', baudRate: 115200, dataBits: 8, parity: 'none', stopBits: 1, flowControl: 'none', lineEnding: 'crlf', showTimestamp: true, hexMode: false, encoding: 'utf8', rxIdleWrapMs: 20 };
    dispatch({ type: 'restoreState', monitors: [{ id: 'm1', index: 1, name: 'M1', config: CFG, sendHistory: [], triggers: [], sequences: [], quickCommands: [], connected: false, ui: null }], serialProfiles: [], quickCommandsScope: 'shared', sharedQuickCommands: [], uiState: {}, options: {} });
    dispatch({ type: 'updateLogBuffer', logBufferKB: 1, logRenderLines: 500 });
    dispatch({ type: 'activateMonitor', monitorId: 'm1' });

    const SHORT = 'I (31) boot: short line 0123456789 0123456789 0123456789';
    for (let i = 0; i < 25000; i++) {
      dispatch({ type: 'logLines', monitorId: 'm1', lines: [`${SHORT} ${i}`], kind: 'text' });
    }
    const cont = window.document.getElementById('log-area')?.querySelector('div');
    const rows = [...(cont as HTMLElement).children];
    expect(rows.length).toBeGreaterThanOrEqual(450);
    expect(rows.length).toBeLessThanOrEqual(500);
  });

  it('drops evicted rows from the DOM when logRenderLines=0 (unlimited render)', () => {
    const { window, dispatch } = buildWebview();
    const CFG = { port: 'COM8', baudRate: 115200, dataBits: 8, parity: 'none', stopBits: 1, flowControl: 'none', lineEnding: 'crlf', showTimestamp: true, hexMode: false, encoding: 'utf8', rxIdleWrapMs: 20 };
    dispatch({ type: 'restoreState', monitors: [{ id: 'm1', index: 1, name: 'M1', config: CFG, sendHistory: [], triggers: [], sequences: [], quickCommands: [], connected: false, ui: null }], serialProfiles: [], quickCommandsScope: 'shared', sharedQuickCommands: [], uiState: {}, options: {} });
    dispatch({ type: 'updateLogBuffer', logBufferKB: 1, logRenderLines: 0 });
    dispatch({ type: 'activateMonitor', monitorId: 'm1' });

    // cap=Infinity 时增量路径没有 cap 裁头兜底：淘汰差量必须直接删除 DOM 头部行，
    // 否则已从数据桶淘汰的行会永久滞留 DOM（无界增长）
    const SHORT = 'I (31) boot: short line 0123456789 0123456789 0123456789';
    for (let i = 0; i < 20000; i++) {
      dispatch({ type: 'logLines', monitorId: 'm1', lines: [`${SHORT} ${i}`], kind: 'text' });
    }
    const cont = window.document.getElementById('log-area')?.querySelector('div');
    const rows = [...(cont as HTMLElement).children].map((r) => (r as HTMLElement).textContent || '');
    // 数据桶按 1KB 字节淘汰后只保留少量行，DOM 应与桶一致（而非累积全部 20000 行）
    expect(rows.length).toBeGreaterThan(1);
    expect(rows.length).toBeLessThan(200);
    expect(rows[rows.length - 1]).toBe(`${SHORT} 19999`);
    expect(rows).not.toContain(`${SHORT} 0`);
  });
});

describe('webview compact log store and removed-monitor cleanup', () => {
  const CFG = { port: 'COM8', baudRate: 115200, dataBits: 8, parity: 'none', stopBits: 1, flowControl: 'none', lineEnding: 'crlf', showTimestamp: false, hexMode: false, encoding: 'utf8', rxIdleWrapMs: 20 };
  const monitor = (id: string, index: number) => ({ id, index, name: id, config: CFG, sendHistory: [], triggers: [], sequences: [], quickCommands: [], connected: false, ui: null });

  it('saves only retained lines after eviction and ring compaction', () => {
    const { window, dispatch, posted } = buildWebview();
    dispatch({ type: 'restoreState', monitors: [monitor('m1', 1)], serialProfiles: [], quickCommandsScope: 'shared', sharedQuickCommands: [], uiState: {}, options: {} });
    dispatch({ type: 'updateLogBuffer', logBufferKB: 1, logRenderLines: 1000 });
    dispatch({ type: 'activateMonitor', monitorId: 'm1' });

    const line = (i: number) => `line-${i}-${'x'.repeat(12)}`;
    for (let i = 0; i < 3000; i++) {
      dispatch({ type: 'logLines', monitorId: 'm1', lines: [line(i)], kind: 'text' });
    }
    window.document.getElementById('btn-save-log')!.click();

    const save = posted.find((message) => message.type === 'saveLogToFile') as { lines: string[] } | undefined;
    expect(save).toBeTruthy();
    expect(save!.lines.length).toBeGreaterThan(1);
    expect(save!.lines.length).toBeLessThan(100);
    expect(save!.lines[save!.lines.length - 1]).toBe(line(2999));
    expect(save!.lines).not.toContain(line(0));
  });

  it('keeps logs only for the active monitor and re-requests a snapshot when switching back', () => {
    const { window, dispatch, posted } = buildWebview();
    dispatch({ type: 'restoreState', monitors: [monitor('m1', 1), monitor('m2', 2)], serialProfiles: [], quickCommandsScope: 'shared', sharedQuickCommands: [], uiState: {}, options: {} });
    dispatch({ type: 'updateLogBuffer', logBufferKB: 1, logRenderLines: 1000 });
    dispatch({ type: 'activateMonitor', monitorId: 'm1' });
    expect(posted.filter((m) => m.type === 'setActiveMonitor').pop()).toMatchObject({ monitorId: 'm1' });
    posted.length = 0;

    dispatch({ type: 'logLines', monitorId: 'm1', lines: ['m1-a', 'm1-b'], kind: 'text' });
    // 非当前显示监视器的日志与在途快照一律丢弃（切回时靠快照恢复）
    dispatch({ type: 'logLines', monitorId: 'm2', lines: ['m2-old'], kind: 'text' });
    dispatch({ type: 'monitorSnapshot', monitorId: 'm2', entries: [{ text: 'stale-m2', kind: 'text' }] });
    window.document.getElementById('btn-save-log')!.click();
    let save = posted.filter((m) => m.type === 'saveLogToFile').pop() as { monitorId: string; lines: string[] };
    expect(save).toMatchObject({ monitorId: 'm1', lines: ['m1-a', 'm1-b'] });

    // 切到 m2：向宿主上报新监视器并请求快照；未收到快照前 m2 本地为空
    posted.length = 0;
    dispatch({ type: 'activateMonitor', monitorId: 'm2' });
    expect(posted.filter((m) => m.type === 'setActiveMonitor').pop()).toMatchObject({ monitorId: 'm2' });
    expect(posted.filter((m) => m.type === 'requestMonitorSnapshot').pop()).toMatchObject({ monitorId: 'm2' });
    dispatch({ type: 'logLines', monitorId: 'm1', lines: ['late-m1'], kind: 'text' }); // 切换瞬间在途旧日志
    window.document.getElementById('btn-save-log')!.click();
    save = posted.filter((m) => m.type === 'saveLogToFile').pop() as { monitorId: string; lines: string[] };
    expect(save).toMatchObject({ monitorId: 'm2', lines: [] });

    // 快照到达后恢复 m2 历史
    dispatch({ type: 'monitorSnapshot', monitorId: 'm2', entries: [{ text: 'm2-snap', kind: 'text' }] });
    window.document.getElementById('btn-save-log')!.click();
    save = posted.filter((m) => m.type === 'saveLogToFile').pop() as { monitorId: string; lines: string[] };
    expect(save).toMatchObject({ monitorId: 'm2', lines: ['m2-snap'] });

    // 切回 m1：释放 m2 的本地日志，再次请求 m1 快照并恢复
    posted.length = 0;
    dispatch({ type: 'activateMonitor', monitorId: 'm1' });
    expect(posted.filter((m) => m.type === 'setActiveMonitor').pop()).toMatchObject({ monitorId: 'm1' });
    expect(posted.filter((m) => m.type === 'requestMonitorSnapshot').pop()).toMatchObject({ monitorId: 'm1' });
    window.document.getElementById('btn-save-log')!.click();
    save = posted.filter((m) => m.type === 'saveLogToFile').pop() as { monitorId: string; lines: string[] };
    expect(save).toMatchObject({ monitorId: 'm1', lines: [] });
    dispatch({ type: 'monitorSnapshot', monitorId: 'm1', entries: [{ text: 'm1-snap', kind: 'text' }] });
    window.document.getElementById('btn-save-log')!.click();
    save = posted.filter((m) => m.type === 'saveLogToFile').pop() as { monitorId: string; lines: string[] };
    expect(save).toMatchObject({ monitorId: 'm1', lines: ['m1-snap'] });
  });

  it('renders cycle-send echoes with the host-supplied timestamp and keeps it in saved logs', () => {
    const { window, dispatch, posted } = buildWebview();
    dispatch({ type: 'restoreState', monitors: [monitor('m1', 1)], serialProfiles: [], quickCommandsScope: 'shared', sharedQuickCommands: [], uiState: {}, options: {} });
    dispatch({ type: 'updateLogBuffer', logBufferKB: 1, logRenderLines: 1000 });
    dispatch({ type: 'activateMonitor', monitorId: 'm1' });

    dispatch({ type: 'periodicTick', monitorId: 'm1', text: 'help', payload: 'help', hexSend: false, echo: true, tsPrefix: '[21:38:23.858] ' });

    const echoRow = window.document.querySelector('#log-area .log-line.log-echo');
    expect(echoRow?.textContent).toBe('[21:38:23.858] TX>> help');
    window.document.getElementById('btn-save-log')!.click();
    const save = posted.filter((m) => m.type === 'saveLogToFile').pop() as { lines: string[] };
    expect(save.lines).toEqual(['[21:38:23.858] TX>> help']);
  });

  it('releases the log bucket of a removed monitor so re-adding it starts empty', () => {
    const { window, dispatch, posted } = buildWebview();
    dispatch({ type: 'restoreState', monitors: [monitor('m1', 1), monitor('m2', 2)], serialProfiles: [], quickCommandsScope: 'shared', sharedQuickCommands: [], uiState: {}, options: {} });
    dispatch({ type: 'updateLogBuffer', logBufferKB: 1, logRenderLines: 1000 });
    dispatch({ type: 'activateMonitor', monitorId: 'm1' });
    dispatch({ type: 'logLines', monitorId: 'm1', lines: ['m1-keep'], kind: 'text' });

    // m2 显示期间有日志，随后被删除
    dispatch({ type: 'activateMonitor', monitorId: 'm2' });
    dispatch({ type: 'monitorSnapshot', monitorId: 'm2', entries: [{ text: 'm2-old', kind: 'text' }] });
    dispatch({ type: 'monitorsChanged', monitors: [monitor('m1', 1)] });
    dispatch({ type: 'monitorsChanged', monitors: [monitor('m1', 1), monitor('m2', 2)] });
    posted.length = 0;
    dispatch({ type: 'activateMonitor', monitorId: 'm2' });
    window.document.getElementById('btn-save-log')!.click();
    const m2Save = posted.filter((message) => message.type === 'saveLogToFile').pop() as { monitorId: string; lines: string[] };
    expect(m2Save.monitorId).toBe('m2');
    expect(m2Save.lines).toEqual([]);
  });
});

describe('log-area copy/save follow the rendered rows', () => {
  const CFG = { port: 'COM8', baudRate: 115200, dataBits: 8, parity: 'none', stopBits: 1, flowControl: 'none', lineEnding: 'crlf', showTimestamp: false, hexMode: false, encoding: 'utf8', rxIdleWrapMs: 20 };
  const monitor = (id: string, index: number) => ({ id, index, name: id, config: CFG, sendHistory: [], triggers: [], sequences: [], quickCommands: [], connected: false, ui: null });

  function stubClipboard(window: any): string[] {
    const copied: string[] = [];
    Object.defineProperty(window.navigator, 'clipboard', {
      configurable: true,
      value: { writeText: async (text: string) => { copied.push(text); } },
    });
    return copied;
  }

  it('copies and saves only the last rendered lines while main buttons keep the full bucket', async () => {
    const { window, dispatch, posted } = buildWebview();
    dispatch({ type: 'restoreState', monitors: [monitor('m1', 1)], serialProfiles: [], quickCommandsScope: 'shared', sharedQuickCommands: [], uiState: {}, options: {} });
    dispatch({ type: 'updateLogBuffer', logBufferKB: 1024, logRenderLines: 1000 });
    dispatch({ type: 'activateMonitor', monitorId: 'm1' });
    const line = (i: number) => `line-${i}`;
    for (let i = 0; i < 1500; i++) {
      dispatch({ type: 'logLines', monitorId: 'm1', lines: [line(i)], kind: 'text' });
    }
    const cont = window.document.getElementById('log-area')?.querySelector('div') as HTMLElement;
    const rows = [...cont.children].map((row) => row.textContent);
    expect(rows.length).toBe(1000);
    expect(rows[0]).toBe(line(500));
    expect(rows[999]).toBe(line(1499));

    posted.length = 0;
    window.document.getElementById('btn-save-visible')!.click();
    const saveArea = posted.filter((m) => m.type === 'saveLogToFile').pop() as { lines: string[] };
    expect(saveArea.lines.length).toBe(1000);
    expect(saveArea.lines[0]).toBe(line(500));
    expect(saveArea.lines[999]).toBe(line(1499));

    posted.length = 0;
    window.document.getElementById('btn-save-log')!.click();
    const saveAll = posted.filter((m) => m.type === 'saveLogToFile').pop() as { lines: string[] };
    expect(saveAll.lines.length).toBe(1500);
    expect(saveAll.lines[0]).toBe(line(0));

    const copied = stubClipboard(window);
    window.document.getElementById('btn-copy-visible')!.click();
    await Promise.resolve();
    const copiedArea = copied[0].split('\n');
    expect(copiedArea.length).toBe(1000);
    expect(copiedArea[0]).toBe(line(500));
    expect(copiedArea[999]).toBe(line(1499));

    window.document.getElementById('btn-copy-log')!.click();
    await Promise.resolve();
    const copiedAll = copied[1].split('\n');
    expect(copiedAll.length).toBe(1500);
    expect(copiedAll[0]).toBe(line(0));
  });

  it('applies the search filter before the render cap for log-area copy/save', async () => {
    const { window, dispatch, posted } = buildWebview();
    dispatch({ type: 'restoreState', monitors: [monitor('m1', 1)], serialProfiles: [], quickCommandsScope: 'shared', sharedQuickCommands: [], uiState: {}, options: {} });
    dispatch({ type: 'updateLogBuffer', logBufferKB: 1024, logRenderLines: 3 });
    dispatch({ type: 'activateMonitor', monitorId: 'm1' });
    dispatch({ type: 'logLines', monitorId: 'm1', lines: ['a-1', 'b-1', 'a-2', 'b-2', 'a-3', 'b-3', 'a-4'], kind: 'text' });
    const search = window.document.getElementById('log-search') as HTMLInputElement;
    search.value = 'A-';
    search.dispatchEvent(new window.Event('input', { bubbles: true }));
    const cont = window.document.getElementById('log-area')?.querySelector('div') as HTMLElement;
    expect([...cont.children].map((row) => row.textContent)).toEqual(['a-2', 'a-3', 'a-4']);

    posted.length = 0;
    window.document.getElementById('btn-save-visible')!.click();
    const saveArea = posted.filter((m) => m.type === 'saveLogToFile').pop() as { lines: string[] };
    expect(saveArea.lines).toEqual(['a-2', 'a-3', 'a-4']);

    const copied = stubClipboard(window);
    window.document.getElementById('btn-copy-visible')!.click();
    await Promise.resolve();
    expect(copied).toEqual(['a-2\na-3\na-4']);
  });

  it('uses the whole bucket for log-area copy/save when logRenderLines is 0', async () => {
    const { window, dispatch, posted } = buildWebview();
    dispatch({ type: 'restoreState', monitors: [monitor('m1', 1)], serialProfiles: [], quickCommandsScope: 'shared', sharedQuickCommands: [], uiState: {}, options: {} });
    dispatch({ type: 'updateLogBuffer', logBufferKB: 1024, logRenderLines: 0 });
    dispatch({ type: 'activateMonitor', monitorId: 'm1' });
    const lines = ['one', 'two', 'three', 'four', 'five'];
    dispatch({ type: 'logLines', monitorId: 'm1', lines, kind: 'text' });

    posted.length = 0;
    window.document.getElementById('btn-save-visible')!.click();
    const saveArea = posted.filter((m) => m.type === 'saveLogToFile').pop() as { lines: string[] };
    expect(saveArea.lines).toEqual(lines);

    const copied = stubClipboard(window);
    window.document.getElementById('btn-copy-visible')!.click();
    await Promise.resolve();
    expect(copied).toEqual([lines.join('\n')]);
  });
});

describe('log split-button menu placement (fixed, viewport-aware)', () => {
  function stubRect(el: Element, rect: { left: number; top: number; width: number; height: number }) {
    const full = { ...rect, right: rect.left + rect.width, bottom: rect.top + rect.height, x: rect.left, y: rect.top, toJSON: () => ({}) };
    (el as any).getBoundingClientRect = () => full;
  }

  function openCopyMenu(anchor: { left: number; top: number; width?: number; height?: number }) {
    const { window } = buildWebview();
    const moreBtn = window.document.getElementById('btn-copy-log-more')!;
    const menu = window.document.getElementById('copy-log-menu')!;
    const width = anchor.width ?? 24;
    const height = anchor.height ?? 24;
    stubRect(moreBtn, { left: anchor.left, top: anchor.top, width, height });
    stubRect(menu, { left: 0, top: 0, width: 190, height: 100 });
    moreBtn.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
    return { menu, left: menu.style.left, top: menu.style.top };
  }

  it('opens down-right by default (left edge aligned with the anchor button)', () => {
    const { menu, left, top } = openCopyMenu({ left: 80, top: 200 });
    expect(menu.classList.contains('hidden')).toBe(false);
    expect(left).toBe('80px');
    expect(top).toBe('226px');
  });

  it('falls back to left-aligned with the button right edge when the right side overflows', () => {
    const { left, top } = openCopyMenu({ left: 900, top: 200 });
    expect(left).toBe('734px');
    expect(top).toBe('226px');
  });

  it('flips above the button when the bottom side overflows', () => {
    const { left, top } = openCopyMenu({ left: 80, top: 700 });
    expect(left).toBe('80px');
    expect(top).toBe('598px');
  });
});

describe('i18n key coverage for panel templates', () => {
  /** 从 HTML 模板收集所有 data-i18n* 键（serial-panel-provider.ts 是模板唯一来源） */
  function collectTemplateKeys(): Set<string> {
    const src = fs.readFileSync(
      path.resolve(__dirname, '..', 'packages', 'serialagent-plus', 'src', 'serial-panel-provider.ts'),
      'utf8',
    );
    const keys = new Set<string>();
    for (const match of src.matchAll(/data-i18n(?:-title|-ph|-aria)?="([a-zA-Z0-9]+)"/g)) {
      keys.add(match[1]);
    }
    for (const match of src.matchAll(/\$\{T\('([a-zA-Z0-9]+)'\)\}/g)) {
      keys.add(match[1]);
    }
    return keys;
  }

  it('every template key exists in both zh-cn and en string tables', () => {
    const i18nSrc = fs.readFileSync(
      path.resolve(__dirname, '..', 'packages', 'serialagent-plus', 'media', 'i18n.js'),
      'utf8',
    );
    const sandbox: Record<string, unknown> = { module: { exports: {} } };
    new Function('module', i18nSrc)(sandbox.module);
    const strings = (sandbox.module.exports as { STRINGS: Record<string, Record<string, string>> }).STRINGS;

    const missing: string[] = [];
    for (const key of collectTemplateKeys()) {
      for (const lang of Object.keys(strings)) {
        if (!strings[lang][key]) { missing.push(`${lang}.${key}`); }
      }
    }
    expect(missing).toEqual([]);
  });
});
