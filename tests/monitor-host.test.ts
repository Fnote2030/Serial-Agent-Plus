import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('vscode', () => ({
  window: {
    showErrorMessage: vi.fn(),
    showWarningMessage: vi.fn(),
  },
}));

import { MonitorHost, MonitorHostEvent } from '../packages/serialagent-plus/src/monitor-host';
import { MonitorRegistry, MonitorStorage } from '../packages/serialagent-plus/src/monitor-registry';
function createStorage(): MonitorStorage {
  const data = new Map<string, unknown>();
  return {
    get: <T>(key: string, defaultValue: T): T => (data.has(key) ? (data.get(key) as T) : defaultValue),
    update: (key: string, value: unknown) => { data.set(key, value); },
  };
}

function attachFakePort(host: MonitorHost, monitorId: string): string[] {
  const writes: string[] = [];
  const manager = host.runtime(monitorId)!.manager as any;
  const port: any = {
    isOpen: true,
    write: (buffer: Buffer, callback: (error?: Error) => void) => {
      writes.push(buffer.toString('utf8'));
      callback();
    },
    removeAllListeners: () => {},
    close: (callback: () => void) => {
      port.isOpen = false;
      callback();
    },
  };
  manager._port = port;
  return writes;
}

describe('MonitorHost periodic send', () => {
  let host: MonitorHost;
  let monitorId: string;
  let events: MonitorHostEvent[];
  let writes: string[];

  beforeEach(() => {
    vi.useFakeTimers();
    const registry = new MonitorRegistry(createStorage());
    monitorId = registry.create().id;
    events = [];
    host = new MonitorHost(registry, (event) => { events.push(event); });
    writes = attachFakePort(host, monitorId);
  });

  afterEach(() => {
    host.dispose();
    vi.useRealTimers();
  });

  it('sends only once per tick when both viewports enable Cycle for the same monitor', () => {
    // 侧边栏与编辑器面板各发一次"开启"：宿主只保留一个定时器
    const options = { enabled: true, intervalMs: 100, text: 'ping', payload: 'ping', hexSend: false, echo: true };
    host.setPeriodicSend(monitorId, options);
    host.setPeriodicSend(monitorId, options);

    vi.advanceTimersByTime(300);

    expect(writes).toEqual(['ping', 'ping', 'ping']);
    expect(events.filter((event) => event.type === 'periodicTick')).toHaveLength(3);
  });

  it('stops the timer and broadcasts the last interval when disabled', () => {
    host.setPeriodicSend(monitorId, { enabled: true, intervalMs: 250, text: 'ping', payload: 'ping' });
    vi.advanceTimersByTime(250);
    expect(writes).toHaveLength(1);

    host.setPeriodicSend(monitorId, { enabled: false, intervalMs: 250 });

    expect(host.periodicState(monitorId)).toEqual({ enabled: false, intervalMs: 250 });
    expect(events).toContainEqual({
      type: 'periodicState',
      monitorId,
      enabled: false,
      intervalMs: 250,
    });

    vi.advanceTimersByTime(500);
    expect(writes).toHaveLength(1);
  });

  it('keeps the configured interval for new views after the timer stops', () => {
    host.setPeriodicSend(monitorId, { enabled: false, intervalMs: 750 });
    expect(host.periodicState(monitorId)).toEqual({ enabled: false, intervalMs: 750 });
  });

  it('uses the escaped payload for text sends while keeping the raw text for echo', () => {
    host.setPeriodicSend(monitorId, {
      enabled: true,
      intervalMs: 100,
      text: 'a\\nb',
      payload: 'a\nb',
      hexSend: false,
      echo: true,
    });

    vi.advanceTimersByTime(100);

    expect(writes).toEqual(['a\nb']);
    const tick = events.find((event) => event.type === 'periodicTick');
    expect(tick).toMatchObject({ text: 'a\\nb', payload: 'a\nb', echo: true });
  });

  it('accumulates terminal bytes queued while disconnected (multi-line paste)', () => {
    const runtime = host.runtime(monitorId)!;
    const manager = runtime.manager as any;
    manager._port = null; // 未连接：字节进入待发缓冲

    runtime.session.handleKey({ type: 'paste', text: 'help\nls\n' });

    expect(runtime.pendingTerminalBytes).toBe('help\rls\r');
    expect(events.filter((event) => event.type === 'terminalConnectRequest')).toHaveLength(1);
  });
});

describe('MonitorHost HEX receive routing', () => {
  let host: MonitorHost;
  let monitorId: string;
  let events: MonitorHostEvent[];

  beforeEach(() => {
    vi.useFakeTimers();
    const registry = new MonitorRegistry(createStorage());
    monitorId = registry.create().id;
    events = [];
    host = new MonitorHost(registry, (event) => { events.push(event); });
    host.runtime(monitorId)!.manager.updateSettings({ hexMode: true, rxIdleWrapMs: 50 });
  });

  afterEach(() => {
    host.dispose();
    vi.useRealTimers();
  });

  it('routes HEX receive straight to log lines without flashing through the terminal live line', () => {
    const runtime = host.runtime(monitorId)!;

    (runtime.manager as any)._processReceivedData(Buffer.from([0x41, 0x42]));

    // 20ms 部分刷新只送增量：不产生日志行，也不进入终端实时行（旧实现会先进实时行）
    vi.advanceTimersByTime(20);
    expect(events.filter((event) => event.type === 'logLines')).toHaveLength(0);
    expect(runtime.session.snapshot().liveLine).toBe('');
    expect(runtime.hexLogPending).toBe('41 42');

    // 空闲换行提交（rxIdleWrapMs=50）：一次性成为完整日志行
    vi.advanceTimersByTime(30);
    expect(events).toContainEqual({ type: 'logLines', monitorId, lines: ['41 42'], kind: 'text' });
    expect(runtime.hexLogPending).toBe('');
    expect(runtime.session.snapshot().liveLine).toBe('');
  });

  it('keeps MCP TX echo working while HEX mode is active', () => {
    (host.runtime(monitorId)!.manager as any).injectTxLog('41 42', true);

    expect(events).toContainEqual(expect.objectContaining({
      type: 'logLines', monitorId, kind: 'echo', timestamped: true,
      lines: [expect.stringMatching(/^\[\d{2}:\d{2}:\d{2}\.\d{3}\] MCP TX HEX>> 41 42$/)],
    }));
  });

  it('flushes the pending HEX line when a complete message line arrives', () => {
    const runtime = host.runtime(monitorId)!;
    (runtime.manager as any)._processReceivedData(Buffer.from([0x41]));
    vi.advanceTimersByTime(20);
    expect(runtime.hexLogPending).toBe('41');

    // 完整消息行（如重连提示）到达：先冲刷未提交 HEX 行，再提交消息行
    (runtime.manager as any)._appendLogLine('[Serial Agent Plus] Reconnected successfully\n');

    expect(events).toContainEqual({
      type: 'logLines', monitorId, lines: ['41', '[Serial Agent Plus] Reconnected successfully'], kind: 'text',
    });
    expect(runtime.hexLogPending).toBe('');
  });
});

describe('MonitorHost trigger-mode send', () => {
  let host: MonitorHost;
  let monitorId: string;
  let events: MonitorHostEvent[];
  let writes: string[];

  beforeEach(() => {
    vi.useFakeTimers();
    const registry = new MonitorRegistry(createStorage());
    monitorId = registry.create().id;
    events = [];
    host = new MonitorHost(registry, (event) => { events.push(event); });
    writes = attachFakePort(host, monitorId);
  });

  afterEach(() => {
    host.dispose();
    vi.useRealTimers();
  });

  it('replies after the delay when a received line contains the trigger text', () => {
    host.setTriggers(monitorId, [{
      id: 't1', enabled: true, hex: false, trigger: 'BOOT', reply: 'AT+START', delayMs: 500, comment: '',
    }]);

    host.runtime(monitorId)!.session.feed('device BOOT ok\r\n');
    expect(writes).toHaveLength(0); // 延时未到不发送

    vi.advanceTimersByTime(500);
    expect(writes).toEqual(['AT+START']);
    expect(events).toContainEqual(expect.objectContaining({
      type: 'logLines', monitorId, kind: 'echo', timestamped: true,
      lines: [expect.stringMatching(/^\[\d{2}:\d{2}:\d{2}\.\d{3}\] TRIGGER>> AT\+START$/)],
    }));
  });

  it('ignores disabled rules and rules without trigger or reply', () => {
    host.setTriggers(monitorId, [
      { id: 't1', enabled: false, hex: false, trigger: 'BOOT', reply: 'AT+START', delayMs: 0, comment: '' },
      { id: 't2', enabled: true, hex: false, trigger: '', reply: 'X', delayMs: 0, comment: '' },
      { id: 't3', enabled: true, hex: false, trigger: 'BOOT', reply: '', delayMs: 0, comment: '' },
    ]);

    host.runtime(monitorId)!.session.feed('BOOT\r\n');
    vi.advanceTimersByTime(1000);
    expect(writes).toHaveLength(0);
  });

  it('resets the pending delay on a newer matching line (no backlog burst)', () => {
    host.setTriggers(monitorId, [{
      id: 't1', enabled: true, hex: false, trigger: 'PING', reply: 'PONG', delayMs: 300, comment: '',
    }]);

    const session = host.runtime(monitorId)!.session;
    session.feed('PING\r\n');
    vi.advanceTimersByTime(200);
    session.feed('PING again\r\n'); // 新命中重置同一条规则的待发定时
    vi.advanceTimersByTime(100);   // 距首次命中 300ms，但距重置只有 100ms
    expect(writes).toHaveLength(0);
    vi.advanceTimersByTime(200);
    expect(writes).toEqual(['PONG']);
  });

  it('matches HEX trigger bytes against the raw line and sends the HEX reply', () => {
    host.runtime(monitorId)!.manager.updateSettings({ hexMode: true, rxIdleWrapMs: 20 });
    host.setTriggers(monitorId, [{
      id: 't1', enabled: true, hex: true, trigger: 'A5 01', reply: '5A A5', delayMs: 0, comment: '',
    }]);

    (host.runtime(monitorId)!.manager as any)._processReceivedData(Buffer.from([0x00, 0xa5, 0x01, 0xff]));
    vi.advanceTimersByTime(20); // HEX 空闲换行提交接收行后触发（回复在下一宏任务发出）
    vi.advanceTimersByTime(10); // 冲刷延时回复的 setTimeout(0)

    // 0x5A 0xA5 经 fake 端口 toString('utf8') 后 0xA5 成为替换符
    expect(writes).toEqual([Buffer.from('5AA5', 'hex').toString('utf8')]);
    expect(events).toContainEqual(expect.objectContaining({
      type: 'logLines', monitorId, kind: 'echo',
      lines: [expect.stringMatching(/^\[\d{2}:\d{2}:\d{2}\.\d{3}\] TRIGGER HEX>> 5A A5$/)],
    }));
  });

  it('matches text triggers while in HEX display mode by decoding the received bytes', () => {
    host.runtime(monitorId)!.manager.updateSettings({ hexMode: true, rxIdleWrapMs: 20 });
    host.setTriggers(monitorId, [{
      id: 't1', enabled: true, hex: false, trigger: 'OK', reply: 'DONE', delayMs: 0, comment: '',
    }]);

    // "OK" 的 ASCII 字节
    (host.runtime(monitorId)!.manager as any)._processReceivedData(Buffer.from([0x4f, 0x4b]));
    vi.advanceTimersByTime(20);
    vi.advanceTimersByTime(10); // 冲刷延时回复的 setTimeout(0)

    expect(writes).toEqual(['DONE']);
  });
});

describe('MonitorHost sequence send', () => {
  let host: MonitorHost;
  let monitorId: string;
  let events: MonitorHostEvent[];
  let writes: string[];

  beforeEach(() => {
    vi.useFakeTimers();
    const registry = new MonitorRegistry(createStorage());
    monitorId = registry.create().id;
    events = [];
    host = new MonitorHost(registry, (event) => { events.push(event); });
    writes = attachFakePort(host, monitorId);
  });

  afterEach(() => {
    host.dispose();
    vi.useRealTimers();
  });

  it('runs ordered rows in ascending order, waiting each row delay between sends', () => {
    host.setSequences(monitorId, [
      { order: 2, hex: false, data: 'second', delayMs: 200, comment: '' },
      { order: 0, hex: false, data: 'skipped', delayMs: 0, comment: '' },
      { order: 1, hex: true, data: 'AA', delayMs: 300, comment: 'first' },
    ]);

    host.runSequence(monitorId, true);

    // 第一行立即发送；SEQ>> 前缀与手动/触发区分（0xAA 经 fake 端口 toString('utf8') 后为替换符）
    expect(writes).toEqual([Buffer.from('AA', 'hex').toString('utf8')]);
    expect(events).toContainEqual(expect.objectContaining({
      type: 'logLines', monitorId, kind: 'echo', timestamped: true,
      lines: [expect.stringMatching(/^\[\d{2}:\d{2}:\d{2}\.\d{3}\] SEQ HEX>> AA$/)],
    }));
    expect(events).toContainEqual({ type: 'sequenceState', monitorId, running: true });

    vi.advanceTimersByTime(300); // 第一行延时
    expect(writes).toEqual([Buffer.from('AA', 'hex').toString('utf8'), 'second']);
    expect(events).toContainEqual(expect.objectContaining({
      type: 'logLines', monitorId, kind: 'echo', timestamped: true,
      lines: [expect.stringMatching(/^\[\d{2}:\d{2}:\d{2}\.\d{3}\] SEQ>> second$/)],
    }));

    vi.advanceTimersByTime(200); // 第二行延时后序列结束
    expect(events).toContainEqual({ type: 'sequenceState', monitorId, running: false });
    vi.advanceTimersByTime(1000);
    expect(writes).toEqual([Buffer.from('AA', 'hex').toString('utf8'), 'second']); // order 0 的行不参与
  });

  it('stops immediately when asked and reports not running', () => {
    host.setSequences(monitorId, [
      { order: 1, hex: false, data: 'a', delayMs: 100, comment: '' },
      { order: 2, hex: false, data: 'b', delayMs: 100, comment: '' },
    ]);

    host.runSequence(monitorId, true);
    expect(writes).toEqual(['a']);

    host.runSequence(monitorId, false);
    vi.advanceTimersByTime(1000);
    expect(writes).toEqual(['a']); // 第二行不再发送
    expect(events).toContainEqual({ type: 'sequenceState', monitorId, running: false });
  });

  it('reports not running when there are no ordered rows or the port is disconnected', () => {
    host.setSequences(monitorId, [{ order: 0, hex: false, data: 'x', delayMs: 0, comment: '' }]);
    host.runSequence(monitorId, true);
    expect(events).toContainEqual({ type: 'sequenceState', monitorId, running: false });

    // 注册表先建监视器再构造宿主（宿主只为构造时已存在的监视器 spawn 运行时）
    const registry2 = new MonitorRegistry(createStorage());
    const id2 = registry2.create().id;
    const disconnected = new MonitorHost(registry2, (event) => { events.push(event); });
    disconnected.setSequences(id2, [{ order: 1, hex: false, data: 'y', delayMs: 0, comment: '' }]);
    disconnected.runSequence(id2, true);
    expect(events).toContainEqual({ type: 'sequenceState', monitorId: id2, running: false });
    disconnected.dispose();
  });

  it('echoes SEQ>> for click-to-send single rows and ignores empty data', () => {
    host.sendSequenceRow(monitorId, 'AT+Z', false);
    expect(writes).toEqual(['AT+Z']);
    expect(events).toContainEqual(expect.objectContaining({
      type: 'logLines', monitorId, kind: 'echo',
      lines: [expect.stringMatching(/^\[\d{2}:\d{2}:\d{2}\.\d{3}\] SEQ>> AT\+Z$/)],
    }));

    host.sendSequenceRow(monitorId, '   ', false);
    expect(writes).toEqual(['AT+Z']);
  });

  it('expands \\r \\n escapes in text-mode sequence and trigger sends', () => {
    host.sendSequenceRow(monitorId, 'AT\\r\\n', false);
    expect(writes).toEqual(['AT\r\n']);
    // 回显保持用户输入原文（不展开转义）
    expect(events).toContainEqual(expect.objectContaining({
      type: 'logLines', monitorId, kind: 'echo',
      lines: [expect.stringMatching(/^\[\d{2}:\d{2}:\d{2}\.\d{3}\] SEQ>> AT\\r\\n$/)],
    }));

    host.setTriggers(monitorId, [{
      id: 't1', enabled: true, hex: false, trigger: 'BOOT', reply: 'OK\\nBYE', delayMs: 0, comment: '',
    }]);
    host.runtime(monitorId)!.session.feed('BOOT\r\n');
    vi.advanceTimersByTime(10); // 冲刷延时回复的 setTimeout(0)
    expect(writes).toEqual(['AT\r\n', 'OK\nBYE']);
  });

  it('does not expand escapes in HEX-mode sends', () => {
    host.sendSequenceRow(monitorId, '41 5c 72 42', true);
    // HEX 按字节发送：5c 72 原样（不当作 \r 解释）
    expect(writes).toEqual([Buffer.from('415C7242', 'hex').toString('utf8')]);
  });

  it('refreshMonitors syncs trigger rules edited in another window and cancels stale replies', () => {
    // 两个窗口共享同一存储（模拟 globalState）：窗口 A 连接设备并配置规则，窗口 B 修改规则
    const shared = createStorage();
    const regA = new MonitorRegistry(shared);
    const id = regA.create().id;
    const hostA = new MonitorHost(regA, () => {});
    const writesA = attachFakePort(hostA, id);
    hostA.setTriggers(id, [{
      id: 't1', enabled: true, hex: false, trigger: 'OLD', reply: 'old-reply', delayMs: 500, comment: '',
    }]);

    // 窗口 B（共享存储的另一个实例）修改同一监视器的规则
    const hostB = new MonitorHost(new MonitorRegistry(shared), () => {});
    hostB.setTriggers(id, [{
      id: 't1', enabled: true, hex: false, trigger: 'NEW', reply: 'new-reply', delayMs: 0, comment: '',
    }]);

    // 窗口 A 聚焦：refreshMonitors 拉取最新规则，作废挂起的旧回复
    expect(hostA.refreshMonitors()).toBe(true);

    hostA.runtime(id)!.session.feed('OLD\r\n');
    vi.advanceTimersByTime(600);
    expect(writesA).not.toContain('old-reply');

    hostA.runtime(id)!.session.feed('NEW\r\n');
    vi.advanceTimersByTime(10);
    expect(writesA).toContain('new-reply');
    hostA.dispose();
    hostB.dispose();
  });

  it('refreshMonitors stops a running sequence on a structural edit in another window', () => {
    // 回归：另一窗口结构性修改顺序行（顺序号/HEX/数据/行数）时必须停止本窗运行中的
    // 序列——循环模式下运行中的序列持启动时快照，不停止会按旧行无限发送；
    // 注释/延时等非结构编辑不打断（与同窗 setSequences 语义一致）
    const shared = createStorage();
    const regA = new MonitorRegistry(shared);
    const id = regA.create().id;
    const hostA = new MonitorHost(regA, (e) => events.push(e));
    const writesA = attachFakePort(hostA, id);
    hostA.setSequences(id, [
      { order: 1, hex: false, data: 'a', delayMs: 100, comment: '' },
      { order: 2, hex: false, data: 'b', delayMs: 100, comment: '' },
    ]);
    hostA.runSequence(id, true, true); // loop 开启：结构性修改后若不停将无限循环

    // 窗口 B（共享存储的另一实例）结构性修改：删掉第 2 行
    const hostB = new MonitorHost(new MonitorRegistry(shared), () => {});
    hostB.setSequences(id, [
      { order: 1, hex: false, data: 'a', delayMs: 100, comment: '' },
    ]);

    // 窗口 A 聚焦：刷新后运行中的序列被停止（有停止广播，不再发送）
    const stoppedBefore = events.filter((e) => e.type === 'sequenceState' && !e.running).length;
    expect(hostA.refreshMonitors()).toBe(true);
    const stoppedAfter = events.filter((e) => e.type === 'sequenceState' && !e.running).length;
    expect(stoppedAfter).toBe(stoppedBefore + 1);

    vi.advanceTimersByTime(5000); // 远超所有行延时 + 轮次
    expect(writesA.filter((w) => w === 'b')).toHaveLength(0); // 删除的行不再被发送
    hostA.dispose();
    hostB.dispose();
  });

  it('refreshMonitors keeps a running sequence alive on a non-structural edit in another window', () => {
    const shared = createStorage();
    const regA = new MonitorRegistry(shared);
    const id = regA.create().id;
    const hostA = new MonitorHost(regA, (e) => events.push(e));
    const writesA = attachFakePort(hostA, id);
    hostA.setSequences(id, [
      { order: 1, hex: false, data: 'a', delayMs: 100, comment: '' },
      { order: 2, hex: false, data: 'b', delayMs: 100, comment: '' },
    ]);
    hostA.runSequence(id, true);

    // 窗口 B 只改注释/延时（非结构变化）
    const hostB = new MonitorHost(new MonitorRegistry(shared), () => {});
    hostB.setSequences(id, [
      { order: 1, hex: false, data: 'a', delayMs: 100, comment: 'edited' },
      { order: 2, hex: false, data: 'b', delayMs: 100, comment: '' },
    ]);

    hostA.refreshMonitors();
    vi.advanceTimersByTime(100); // 第一行延时
    expect(writesA).toContain('a'); // 运行未被打断，照常发送
    hostA.dispose();
    hostB.dispose();
  });

  it('keeps a running sequence alive when only comment/delay are edited', () => {    host.setSequences(monitorId, [
      { order: 1, hex: false, data: 'a', delayMs: 100, comment: 'first' },
      { order: 2, hex: false, data: 'b', delayMs: 100, comment: '' },
    ]);
    host.runSequence(monitorId, true);
    const runningCountAfterStart = events.filter((e) => e.type === 'sequenceState' && e.running).length;

    // 只改注释与延时：不打断运行中的序列（无停止广播，仍按原延时完成）
    const result = host.setSequences(monitorId, [
      { order: 1, hex: false, data: 'a', delayMs: 500, comment: 'edited comment' },
      { order: 2, hex: false, data: 'b', delayMs: 100, comment: '' },
    ]);
    expect(result.structuralChange).toBe(false);
    // 编辑后立即推进 100ms：原延时（100ms）内第二行照常发出（运行未被打断）
    vi.advanceTimersByTime(100);
    expect(writes).toEqual(['a', 'b']);
    // 只有一次 running=true 启动广播、一次运行结束的 running=false，没有中间停止广播
    expect(events.filter((event) => event.type === 'sequenceState' && event.running))
      .toHaveLength(runningCountAfterStart);
    expect(events).toContainEqual({ type: 'sequenceState', monitorId, running: false });
  });

  it('stops a running sequence when a structural field changes (order/hex/data)', () => {
    host.setSequences(monitorId, [
      { order: 1, hex: false, data: 'a', delayMs: 100, comment: '' },
      { order: 2, hex: false, data: 'b', delayMs: 100, comment: '' },
    ]);
    host.runSequence(monitorId, true);

    // 改数据（结构变化）：立即停止
    const result = host.setSequences(monitorId, [
      { order: 1, hex: false, data: 'a-changed', delayMs: 100, comment: '' },
      { order: 2, hex: false, data: 'b', delayMs: 100, comment: '' },
    ]);
    expect(result.structuralChange).toBe(true);
    expect(events).toContainEqual({ type: 'sequenceState', monitorId, running: false });
    vi.advanceTimersByTime(1000);
    expect(writes).toEqual(['a']);
  });

  it('loops from the first row after the last row when loop is enabled', () => {
    host.setSequences(monitorId, [
      { order: 1, hex: false, data: 'a', delayMs: 100, comment: '' },
      { order: 2, hex: false, data: 'b', delayMs: 150, comment: '' },
    ]);

    host.runSequence(monitorId, true, true);
    expect(writes).toEqual(['a']);

    vi.advanceTimersByTime(100); // t=100: a 延时到，发 b
    expect(writes).toEqual(['a', 'b']);
    vi.advanceTimersByTime(150); // t=250: b 延时到（循环：回到第一行），发 a
    expect(writes).toEqual(['a', 'b', 'a']);
    vi.advanceTimersByTime(150); // t=400: a 延时到，发 b
    expect(writes).toEqual(['a', 'b', 'a', 'b']);
    expect(events.filter((event) => event.type === 'sequenceState' && event.running)).toHaveLength(1);

    // 循环运行中手动停止：已调度的下一行定时被取消
    host.runSequence(monitorId, false);
    vi.advanceTimersByTime(1000);
    expect(writes).toEqual(['a', 'b', 'a', 'b']);
    expect(events).toContainEqual({ type: 'sequenceState', monitorId, running: false });
  });

  it('loop=false finishes after one pass (no restart)', () => {
    host.setSequences(monitorId, [
      { order: 1, hex: false, data: 'a', delayMs: 100, comment: '' },
      { order: 2, hex: false, data: 'b', delayMs: 100, comment: '' },
    ]);

    host.runSequence(monitorId, true, false);
    vi.advanceTimersByTime(1000);
    expect(writes).toEqual(['a', 'b']);
    expect(events).toContainEqual({ type: 'sequenceState', monitorId, running: false });
  });
});
