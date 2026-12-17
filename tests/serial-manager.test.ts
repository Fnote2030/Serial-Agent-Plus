import { describe, expect, it, beforeEach, afterEach, vi } from 'vitest';
import { SerialManager, comparePortPaths } from '../packages/serialagent-plus/src/serial-manager';

describe('comparePortPaths (natural numeric sort)', () => {
  it('orders COM ports numerically, not lexicographically', () => {
    const paths = ['COM10', 'COM2', 'COM1', 'COM25', 'com3'];
    expect([...paths].sort(comparePortPaths)).toEqual(['COM1', 'COM2', 'com3', 'COM10', 'COM25']);
  });

  it('also sorts Unix-style device paths numerically', () => {
    expect([...['/dev/ttyUSB10', '/dev/ttyUSB2', '/dev/ttyACM0', '/dev/ttyUSB3']].sort(comparePortPaths))
      .toEqual(['/dev/ttyACM0', '/dev/ttyUSB2', '/dev/ttyUSB3', '/dev/ttyUSB10']);
  });
});


describe('SerialManager RX timestamp routing', () => {
  let manager: SerialManager;
  let webviewLines: string[];

  beforeEach(() => {
    manager = new SerialManager();
    webviewLines = [];
    manager.setCallbacks({
      onLog: (text) => { webviewLines.push(text); },
      onStatus: () => {},
      onError: () => {},
    });
    manager.updateSettings({ showTimestamp: true });
  });

  afterEach(() => {
    (manager as any)._clearRxPartialFlush();
    (manager as any)._clearRxWrap();
    vi.useRealTimers();
  });

  it('sends raw lines to the webview channel while the log buffer keeps timestamps', () => {
    (manager as any)._processReceivedData(Buffer.from('hello\r\n'));

    expect(webviewLines).toEqual(['hello\n']);
    const buffer = manager.getLogBuffer();
    expect(buffer[buffer.length - 1]).toMatch(/^\[\d{2}:\d{2}:\d{2}\.\d{3}\] hello$/);
  });

  it('does not leak a timestamp into the empty echo line after Enter (msh redraw flow)', () => {
    // 设备 redraw 输出提示符 + 召回的命令（无换行），先走 partial flush
    (manager as any)._processReceivedData(Buffer.from('msh > list thread'));
    (manager as any)._flushPendingRx();
    // 回车后设备回显 \n，随后输出表头
    (manager as any)._processReceivedData(Buffer.from('\r\nthread pri ...\r\n'));

    // webview 通道必须全是原始文本：若空行带 "[hh:mm:ss.mss] " 前缀，
    // webview 行模拟器会拼出 "msh > list thread[04:36:06.078]"
    expect(webviewLines).toEqual(['msh > list thread', '\n', 'thread pri ...\n']);

    const buffer = manager.getLogBuffer();
    expect(buffer[1]).toMatch(/^\[\d{2}:\d{2}:\d{2}\.\d{3}\] $/);
    expect(buffer[2]).toMatch(/^\[\d{2}:\d{2}:\d{2}\.\d{3}\] thread pri \.\.\.$/);
  });

  it('MCP TX echo carries exactly one timestamp: raw text on the webview channel', () => {
    manager.injectTxLog('help');

    // webview 显示时自行加时间戳；宿主再塞一个就会显示成 "[t1] [t2] MCP TX>> help"
    expect(webviewLines).toEqual(['MCP TX>> help\n']);
    const buffer = manager.getLogBuffer();
    expect(buffer[buffer.length - 1]).toMatch(/^\[\d{2}:\d{2}:\d{2}\.\d{3}\] MCP TX>> help$/);
  });

  it('MCP TX echo stays plain on both channels when timestamps are off', () => {
    manager.updateSettings({ showTimestamp: false });
    manager.injectTxLog('help');

    expect(webviewLines).toEqual(['MCP TX>> help\n']);
    expect(manager.getLogBuffer()[manager.getLogBuffer().length - 1]).toBe('MCP TX>> help');
  });

  it('MCP HEX echo is labelled MCP TX HEX>> with normalised bytes and a leading timestamp', () => {
    manager.injectTxLog('112233', true);

    // 时间戳在行首（"TX 在时间前面" 的旧格式已修正），HEX 回显用独立标签
    expect(webviewLines).toEqual(['MCP TX HEX>> 11 22 33\n']);
    const last = manager.getLogBuffer()[manager.getLogBuffer().length - 1];
    expect(last).toMatch(/^\[\d{2}:\d{2}:\d{2}\.\d{3}\] MCP TX HEX>> 11 22 33$/);
  });
});

describe('SerialManager log buffer byte cap (logBufferKB)', () => {
  let manager: SerialManager;

  beforeEach(() => {
    manager = new SerialManager();
    manager.setCallbacks({ onLog: () => {}, onStatus: () => {}, onError: () => {} });
  });

  afterEach(() => {
    (manager as any)._clearRxPartialFlush();
    (manager as any)._clearRxWrap();
  });

  it('drops the oldest lines once the total exceeds the configured KB budget', () => {
    manager.updateSettings({ logBufferKB: 1 }); // 1KB
    manager.injectLog('a'.repeat(600));
    manager.injectLog('b'.repeat(600));
    manager.injectLog('c'.repeat(600));

    const buffer = manager.getLogBuffer();
    expect(buffer).toHaveLength(1); // 1200B > 1024B，仅保留最新一条
    expect(buffer[0].startsWith('c')).toBe(true);
  });

  it('retains more history when the KB budget is larger', () => {
    manager.updateSettings({ logBufferKB: 2 }); // 2KB
    manager.injectLog('a'.repeat(600));
    manager.injectLog('b'.repeat(600));
    manager.injectLog('c'.repeat(600));

    expect(manager.getLogBuffer()).toHaveLength(3); // 1800B ≤ 2048B
  });

  it('evicts via a head pointer and compacts dead entries without losing retained lines', () => {
    manager.updateSettings({ logBufferKB: 1 }); // 1KB
    const line = (i: number) => `line-${i}-${'x'.repeat(12)}`;
    for (let i = 0; i < 3000; i++) { manager.injectLog(line(i)); }

    const buffer = manager.getLogBuffer();
    expect(buffer.length).toBeGreaterThan(1);
    expect(buffer.length).toBeLessThan(100);
    expect(buffer[buffer.length - 1]).toBe(line(2999));
    expect(buffer[0]).not.toBe(line(0));
    // 淘汰后仍按字节预算裁剪（允许最后一行本身接近上限）
    expect(buffer.reduce((sum, entry) => sum + Buffer.byteLength(entry, 'utf8'), 0)).toBeLessThanOrEqual(1024);
  });
});

describe('SerialManager idle-gap line wrap (rxIdleWrapMs)', () => {
  let manager: SerialManager;
  let webviewLines: string[];

  beforeEach(() => {
    vi.useFakeTimers();
    manager = new SerialManager();
    webviewLines = [];
    manager.setCallbacks({
      onLog: (text) => { webviewLines.push(text); },
      onStatus: () => {},
      onError: () => {},
    });
    manager.updateSettings({ showTimestamp: true, rxIdleWrapMs: 100 });
  });

  it('HEX mode: raw hex on the webview channel, exactly one timestamp in the log buffer', () => {
    manager.updateSettings({ hexMode: true });
    (manager as any)._processReceivedData(Buffer.from([0xab, 0xcd]));
    vi.advanceTimersByTime(20);   // partial flush: live line
    vi.advanceTimersByTime(80);   // idle wrap: commit

    // webview 通道只出现一次 hex 文本 + 一次换行提交（时间戳由 webview 显示层添加）
    expect(webviewLines).toEqual(['AB CD', '\n']);
    const buffer = manager.getLogBuffer();
    expect(buffer).toHaveLength(1);
    expect(buffer[0]).toMatch(/^\[\d{2}:\d{2}:\d{2}\.\d{3}\] AB CD$/);
  });

  it('HEX mode: bytes within the idle gap stay on one line, a later burst starts a new line', () => {
    manager.updateSettings({ hexMode: true });
    (manager as any)._processReceivedData(Buffer.from([0x01]));
    vi.advanceTimersByTime(20);
    (manager as any)._processReceivedData(Buffer.from([0x02, 0x03])); // 间隔 < 100ms，同一行
    vi.advanceTimersByTime(20);
    vi.advanceTimersByTime(80); // 空闲超过 100ms，提交

    expect(webviewLines).toEqual(['01', ' 02 03', '\n']);
    expect(manager.getLogBuffer()).toHaveLength(1);
    expect(manager.getLogBuffer()[0]).toMatch(/01 02 03$/);

    (manager as any)._processReceivedData(Buffer.from([0xff]));
    vi.advanceTimersByTime(20);
    vi.advanceTimersByTime(80);
    expect(manager.getLogBuffer()).toHaveLength(2); // 新的一行
  });

  it('text mode: unterminated data stays on the live line (no idle wrap)', () => {
    (manager as any)._processReceivedData(Buffer.from('msh > '));
    vi.advanceTimersByTime(20);
    vi.advanceTimersByTime(500); // 远超空闲阈值：文本模式不提交

    expect(webviewLines).toEqual(['msh > ']); // 无换行提交
    expect(manager.getLogBuffer()).toEqual(['msh > ']);
  });

  it('text mode: reassembles lines split across chunks and keeps the unterminated tail pending', () => {
    manager.updateSettings({ showTimestamp: false });
    (manager as any)._processReceivedData(Buffer.from('abc'));
    (manager as any)._processReceivedData(Buffer.from('def\r'));
    (manager as any)._processReceivedData(Buffer.from('\nnext-'));
    (manager as any)._processReceivedData(Buffer.from('line'));

    expect(webviewLines).toEqual(['abcdef\n']);
    expect(manager.getLogBuffer()).toEqual(['abcdef']);

    vi.advanceTimersByTime(20); // partial flush of the remaining unterminated line
    expect(manager.getLogBuffer()).toEqual(['abcdef', 'next-line']);
  });

  it('text mode: flushes with a warning once an unterminated stream exceeds the 1MB guard', () => {
    manager.updateSettings({ showTimestamp: false, logBufferKB: 10240 });
    (manager as any)._processReceivedData(Buffer.alloc(600_000, 0x61));
    (manager as any)._processReceivedData(Buffer.alloc(500_000, 0x62));

    const buffer = manager.getLogBuffer();
    expect(buffer[0]).toBe('[WARN] RX buffer overflow (1048576 bytes), force flushing');
    expect(buffer[1]).toHaveLength(1_100_000);
    expect(buffer[1].startsWith('aaa')).toBe(true);
    expect(buffer[1].endsWith('bbb')).toBe(true);
    // 溢出冲刷后缓冲清空，后续数据重新累积
    (manager as any)._processReceivedData(Buffer.from('tail\n'));
    expect(manager.getLogBuffer().pop()).toBe('tail');
  });

  it('HEX mode: several chunks flushed together are joined with single spaces', () => {
    manager.updateSettings({ hexMode: true, rxIdleWrapMs: 5 });
    (manager as any)._processReceivedData(Buffer.from([0x01, 0x02]));
    (manager as any)._processReceivedData(Buffer.from([0x03]));
    vi.advanceTimersByTime(5); // wrap 先于 20ms partial：一次性送出全部增量

    expect(webviewLines).toEqual(['01 02 03', '\n']);
    expect(manager.getLogBuffer()[0]).toMatch(/01 02 03$/);
  });

  it('HEX mode: wrap threshold below the 20ms partial flush still commits immediately', () => {
    manager.updateSettings({ hexMode: true, rxIdleWrapMs: 5 });
    (manager as any)._processReceivedData(Buffer.from([0xaa]));
    vi.advanceTimersByTime(5); // wrap 先同步送出增量再提交，不等待 20ms partial flush

    expect(webviewLines).toEqual(['AA', '\n']);
    expect(manager.getLogBuffer()[0]).toMatch(/AA$/);
  });

  it('HEX mode: forces a wrap commit when a single line exceeds the 1MB guard', () => {
    // 缓冲预算调大到 10MB，避免 1.2MB 的强制换行行本身被日志字节上限逐出
    manager.updateSettings({ hexMode: true, logBufferKB: 10240 });
    // 400000 字节 → hex 字符串约 1.2MB，超过单行保护上限，立即强制提交
    (manager as any)._processReceivedData(Buffer.alloc(400_000, 0x55));

    // 增量已送出且换行已提交（无需等待空闲定时器）
    expect(webviewLines[webviewLines.length - 1]).toBe('\n');
    const buffer = manager.getLogBuffer();
    expect(buffer).toHaveLength(1);
    expect(buffer[0].endsWith('55')).toBe(true);
    // 提交后累积状态清零，后续字节进入新行
    (manager as any)._processReceivedData(Buffer.from([0x01]));
    vi.advanceTimersByTime(20);
    vi.advanceTimersByTime(80);
    expect(manager.getLogBuffer()).toHaveLength(2);
  });

  it('flushes pending HEX line when switching HEX back to text', () => {
    manager.updateSettings({ hexMode: true });
    (manager as any)._processReceivedData(Buffer.from([0x10, 0x20]));
    vi.advanceTimersByTime(20);
    manager.updateSettings({ hexMode: false });
    expect(webviewLines).toEqual(['10 20', '\n']);
    expect(manager.getLogBuffer()[0]).toMatch(/10 20$/);
  });
});

describe('SerialManager raw-byte hex ring buffer (getHexBuffer)', () => {
  let manager: SerialManager;

  beforeEach(() => {
    manager = new SerialManager();
    manager.setCallbacks({
      onLog: () => {},
      onStatus: () => {},
      onError: () => {},
    });
  });

  afterEach(() => {
    (manager as any)._clearRxPartialFlush();
    (manager as any)._clearRxWrap();
    vi.useRealTimers();
  });

  it('captures RX chunks aggregated into hex text blocks', () => {
    (manager as any)._processReceivedData(Buffer.from('ok\r\n'));
    (manager as any)._processReceivedData(Buffer.from([0x00, 0xff]));

    // 聚合语义：两个 chunk 共 6 字节 < 256 → 合并为一个块
    const buffer = manager.getHexBuffer();
    expect(buffer).toHaveLength(1);
    expect(buffer[0]).toBe('6F 6B 0D 0A 00 FF');
  });

  it('splits aggregated blocks at RX_HEX_BLOCK_BYTES (256 bytes)', () => {
    (manager as any)._processReceivedData(Buffer.alloc(300, 0xab));
    const buffer = manager.getHexBuffer();
    // 300 字节 → 满块 256 + 读取时尾部冲刷挂起 44（getHexBuffer 语义 = 完整数据）
    expect(buffer).toHaveLength(2);
    expect(buffer[0].split(' ')).toHaveLength(256);
    expect(buffer[1].split(' ')).toHaveLength(44);
    expect(buffer[1].endsWith('AB')).toBe(true);
  });

  it('flushes the pending partial block when reading (copy/save path), not on clear', () => {
    (manager as any)._processReceivedData(Buffer.from([0x11]));
    // 挂起半块：getHexBuffer 读取时尾部冲刷（复制/保存路径拿得到数据）
    expect(manager.getHexBuffer()).toEqual(['11']);

    // clearLog 语义 = 丢弃：挂起半块一并清空，不产生块
    (manager as any)._processReceivedData(Buffer.from([0x22]));
    manager.clearLog();
    expect(manager.getHexBuffer()).toEqual([]);
  });

  it('keeps the newest hex blocks after head-pointer compaction', () => {
    manager.updateSettings({ logBufferKB: 1 }); // 1KB hex text ≈ 1 个 256 字节块
    for (let i = 0; i < 1200; i++) {
      (manager as any)._pushHexBuffer(Buffer.alloc(256, i & 0xff));
    }
    (manager as any)._pushHexBuffer(Buffer.from([0x11]));

    const blocks = manager.getHexBuffer();
    expect(blocks).toHaveLength(2);
    expect(blocks[0]).toBe(Array(256).fill('AF').join(' ')); // 1199 & 0xff = 0xAF
    expect(blocks[1]).toBe('11');
  });
});
