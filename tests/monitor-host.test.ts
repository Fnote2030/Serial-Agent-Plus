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

    expect(events).toContainEqual({ type: 'logLines', monitorId, lines: ['MCP TX HEX>> 41 42'], kind: 'echo' });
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
      id: 't1', enabled: true, hex: false, trigger: 'BOOT', reply: 'AT+START', delayMs: 500,
    }]);

    host.runtime(monitorId)!.session.feed('device BOOT ok\r\n');
    expect(writes).toHaveLength(0); // 延时未到不发送

    vi.advanceTimersByTime(500);
    expect(writes).toEqual(['AT+START']);
    expect(events).toContainEqual({ type: 'logLines', monitorId, lines: ['TRIGGER>> AT+START'], kind: 'echo' });
  });

  it('ignores disabled rules and rules without trigger or reply', () => {
    host.setTriggers(monitorId, [
      { id: 't1', enabled: false, hex: false, trigger: 'BOOT', reply: 'AT+START', delayMs: 0 },
      { id: 't2', enabled: true, hex: false, trigger: '', reply: 'X', delayMs: 0 },
      { id: 't3', enabled: true, hex: false, trigger: 'BOOT', reply: '', delayMs: 0 },
    ]);

    host.runtime(monitorId)!.session.feed('BOOT\r\n');
    vi.advanceTimersByTime(1000);
    expect(writes).toHaveLength(0);
  });

  it('resets the pending delay on a newer matching line (no backlog burst)', () => {
    host.setTriggers(monitorId, [{
      id: 't1', enabled: true, hex: false, trigger: 'PING', reply: 'PONG', delayMs: 300,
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
      id: 't1', enabled: true, hex: true, trigger: 'A5 01', reply: '5A A5', delayMs: 0,
    }]);

    (host.runtime(monitorId)!.manager as any)._processReceivedData(Buffer.from([0x00, 0xa5, 0x01, 0xff]));
    vi.advanceTimersByTime(20); // HEX 空闲换行提交接收行后触发（回复在下一宏任务发出）
    vi.advanceTimersByTime(10); // 冲刷延时回复的 setTimeout(0)

    // 0x5A 0xA5 经 fake 端口 toString('utf8') 后 0xA5 成为替换符
    expect(writes).toEqual([Buffer.from('5AA5', 'hex').toString('utf8')]);
    expect(events).toContainEqual({ type: 'logLines', monitorId, lines: ['TRIGGER HEX>> 5A A5'], kind: 'echo' });
  });

  it('matches text triggers while in HEX display mode by decoding the received bytes', () => {
    host.runtime(monitorId)!.manager.updateSettings({ hexMode: true, rxIdleWrapMs: 20 });
    host.setTriggers(monitorId, [{
      id: 't1', enabled: true, hex: false, trigger: 'OK', reply: 'DONE', delayMs: 0,
    }]);

    // "OK" 的 ASCII 字节
    (host.runtime(monitorId)!.manager as any)._processReceivedData(Buffer.from([0x4f, 0x4b]));
    vi.advanceTimersByTime(20);
    vi.advanceTimersByTime(10); // 冲刷延时回复的 setTimeout(0)

    expect(writes).toEqual(['DONE']);
  });
});
