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
  <input id="log-search-input" type="text" />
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
});
