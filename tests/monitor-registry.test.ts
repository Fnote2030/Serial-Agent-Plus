import { describe, expect, it } from 'vitest';
import { MonitorRegistry, MonitorStorage, normalizeTriggerRules, normalizeSequenceRows } from '../packages/serialagent-plus/src/monitor-registry';
import { DEFAULT_CONFIG } from '../packages/serialagent-plus/src/types';

function memoryStorage(initial: Record<string, unknown> = {}): MonitorStorage & { data: Map<string, unknown> } {
  const data = new Map<string, unknown>(Object.entries(initial));
  return {
    data,
    get: <T>(key: string, defaultValue: T): T => (data.has(key) ? (data.get(key) as T) : defaultValue),
    update: (key: string, value: unknown) => { data.set(key, value); },
  };
}

describe('normalizeTriggerRules', () => {
  it('caps rows at 20, clamps delay, and coerces dirty fields', () => {
    const input = Array.from({ length: 25 }, (_, i) => ({
      id: `t${i + 1}`, enabled: i < 3, hex: 'yes', trigger: `t${i}`, reply: 'OK', delayMs: 999999,
    }));
    const rules = normalizeTriggerRules(input);
    expect(rules).toHaveLength(20);
    expect(rules[0]).toEqual({ id: 't1', enabled: true, hex: false, trigger: 't0', reply: 'OK', delayMs: 600000, comment: '' });
    expect(rules[20]).toBeUndefined();
    expect(rules.every((rule) => rule.enabled === false || rule.enabled === true)).toBe(true);
  });

  it('keeps only the provided rows (sparse storage); the webview pads display rows', () => {
    expect(normalizeTriggerRules(null)).toEqual([]);
    const rules = normalizeTriggerRules([{ enabled: true, trigger: 'x', reply: 'y', comment: '握手' }]);
    expect(rules).toHaveLength(1);
    expect(rules[0]).toMatchObject({ id: 't1', enabled: true, trigger: 'x', reply: 'y', delayMs: 0, comment: '握手' });
  });
});

describe('normalizeSequenceRows', () => {
  it('caps rows at 20 and clamps order/delay; order 0 stays 0', () => {
    const input = Array.from({ length: 25 }, (_, i) => ({
      order: i + 1, hex: i % 2 === 0, data: `d${i}`, delayMs: 5000, comment: `c${i}`,
    }));
    const rows = normalizeSequenceRows(input);
    expect(rows).toHaveLength(20);
    expect(rows[0]).toEqual({ order: 1, hex: true, data: 'd0', delayMs: 5000, comment: 'c0' });
    expect(rows[19].order).toBe(20);
  });

  it('coerces dirty fields: negative/invalid order becomes 0, huge delay clamps', () => {
    const rows = normalizeSequenceRows([
      { order: -5, data: 'x' },
      { order: 'abc', data: 'y', delayMs: 999999999 },
      { order: 1000, data: '', comment: 42 },
    ]);
    expect(rows[0]).toMatchObject({ order: 0, hex: false, data: 'x', delayMs: 0, comment: '' });
    expect(rows[1]).toMatchObject({ order: 0, data: 'y', delayMs: 600000 });
    expect(rows[2]).toMatchObject({ order: 999, data: '', comment: '' });
  });

  it('ignores non-array input', () => {
    expect(normalizeSequenceRows(null)).toEqual([]);
    expect(normalizeSequenceRows('nope')).toEqual([]);
  });
});

describe('MonitorRegistry allocation', () => {
  it('starts with one migrated monitor (index 1, default name)', () => {
    const reg = new MonitorRegistry(memoryStorage());
    expect(reg.count()).toBe(1);
    const first = reg.list()[0];
    expect(first.index).toBe(1);
    expect(first.name).toBe('Serial Monitor1');
    expect(reg.canCreate()).toBe(true);
    expect(reg.canDelete()).toBe(false); // 最少保留 1 个
  });

  it('allocates smallest free index and default name (1..3, delete 2, recreate → 2)', () => {
    const reg = new MonitorRegistry(memoryStorage());
    reg.create(); // 2
    reg.create(); // 3
    expect(reg.list().map((m) => m.index)).toEqual([1, 2, 3]);

    const second = reg.list()[1];
    reg.delete(second.id);
    const recreated = reg.create();
    expect(recreated.index).toBe(2);
    expect(recreated.name).toBe('Serial Monitor2');
  });

  it('default name allocation skips names taken by renames (independent of index)', () => {
    const reg = new MonitorRegistry(memoryStorage());
    const first = reg.list()[0];
    const second = reg.create(); // index 2, name Serial Monitor2
    reg.rename(first.id, 'Main');
    reg.rename(second.id, 'Serial Monitor1'); // 默认名 1 被 index 2 的监视器占用
    reg.delete(first.id);                      // 释放 index 1
    const third = reg.create();
    // index 复用 1；默认名 1 已被占用 → 分配最小空闲默认名 Serial Monitor2
    expect(third.index).toBe(1);
    expect(third.name).toBe('Serial Monitor2');
    expect(reg.list().map((m) => `${m.index}=${m.name}`)).toEqual([
      '1=Serial Monitor2',
      '2=Serial Monitor1',
    ]);
  });

  it('caps at 10 monitors', () => {
    const reg = new MonitorRegistry(memoryStorage());
    for (let i = 0; i < 9; i++) { reg.create(); }
    expect(reg.count()).toBe(10);
    expect(reg.canCreate()).toBe(false);
    expect(() => reg.create()).toThrow(/limit reached/i);
  });

  it('rename keeps index and enforces uniqueness (case-insensitive)', () => {
    const reg = new MonitorRegistry(memoryStorage());
    reg.create();
    const [first, second] = reg.list();
    reg.rename(second.id, 'Debug UART');
    expect(second.index).toBe(2);
    expect(() => reg.rename(first.id, 'debug uart')).toThrow(/already in use/i);
    expect(() => reg.rename(first.id, '   ')).toThrow(/empty/i);
  });
});

describe('MonitorRegistry resolve', () => {
  it('resolves by index (number or numeric string) and by name (case-insensitive)', () => {
    const reg = new MonitorRegistry(memoryStorage());
    const second = reg.create();
    reg.rename(second.id, 'Debug');
    expect(reg.resolve(2)?.id).toBe(second.id);
    expect(reg.resolve('2')?.id).toBe(second.id);
    expect(reg.resolve('debug')?.id).toBe(second.id);
    expect(reg.resolve('Serial Monitor1')?.index).toBe(1);
    expect(reg.resolve(7)).toBeUndefined();
  });
});

describe('MonitorRegistry persistence', () => {
  it('migrates legacy serialConfig + sendHistory into monitor 1', () => {
    const storage = memoryStorage({
      serialConfig: { ...DEFAULT_CONFIG, port: 'COM7', baudRate: 9600 },
      sendHistory: ['ls', 'ps'],
    });
    const reg = new MonitorRegistry(storage);
    const first = reg.list()[0];
    expect(first.config.port).toBe('COM7');
    expect(first.config.baudRate).toBe(9600);
    expect(first.sendHistory).toEqual(['ls', 'ps']);
    // 迁移结果已写回 monitors 键，二次加载不再走迁移
    const reg2 = new MonitorRegistry(storage);
    expect(reg2.list()[0].config.port).toBe('COM7');
  });

  it('round-trips monitors across storage', () => {
    const storage = memoryStorage();
    const reg = new MonitorRegistry(storage);
    const extra = reg.create();
    reg.rename(extra.id, 'RTT');
    const reg2 = new MonitorRegistry(storage);
    expect(reg2.list().map((m) => m.name)).toEqual(['Serial Monitor1', 'RTT']);
  });

  it('persists config and sendHistory updates', () => {
    const storage = memoryStorage();
    const reg = new MonitorRegistry(storage);
    const first = reg.list()[0];
    reg.updateConfig(first.id, { port: 'COM3' });
    reg.updateSendHistory(first.id, ['hello']);
    const reg2 = new MonitorRegistry(storage);
    expect(reg2.list()[0].config.port).toBe('COM3');
    expect(reg2.list()[0].sendHistory).toEqual(['hello']);
  });

  it('stores quick commands per monitor and caps at 12', () => {
    const storage = memoryStorage();
    const reg = new MonitorRegistry(storage);
    const first = reg.list()[0];
    const second = reg.create();

    const cmds = Array.from({ length: 15 }, (_, i) => ({ id: `c${i + 1}`, label: `L${i + 1}`, value: `cmd${i + 1}` }));
    const saved = reg.updateQuickCommands(first.id, cmds);
    expect(saved).toHaveLength(12);
    expect(saved[0]).toMatchObject({ id: 'c1', label: 'L1', value: 'cmd1' });

    // 每个监视器独立；未知 id 返回空列表
    expect(reg.get(second.id)!.quickCommands).toEqual([]);
    reg.updateQuickCommands(second.id, [{ id: 'x', label: 'X', value: 'ATZ', hexSend: true }]);
    expect(reg.get(first.id)!.quickCommands).toHaveLength(12);
    expect(reg.get(second.id)!.quickCommands).toEqual([{ id: 'x', label: 'X', value: 'ATZ', hexSend: true }]);
    expect(reg.updateQuickCommands('no-such', [{ id: 'a', label: 'a', value: 'b' }])).toEqual([]);

    // 持久化往返 + 脏数据规整（缺 id/label/value 的条目被剔除）
    reg.updateQuickCommands(first.id, [{ label: 'no-id', value: 'v' }, { id: 'c2', label: 'L2', value: 'cmd2' }]);
    const reg2 = new MonitorRegistry(storage);
    expect(reg2.list()[0].quickCommands).toEqual([{ id: 'c2', label: 'L2', value: 'cmd2', hexSend: false }]);
  });

  it('migrates the legacy global quickCommands key into monitor 1 and deletes it', () => {
    const storage = memoryStorage({
      serialConfig: { ...DEFAULT_CONFIG },
      quickCommands: [{ id: 'old1', label: 'Legacy', value: 'AT', hexSend: false }],
    });
    const reg = new MonitorRegistry(storage);
    expect(reg.list()[0].quickCommands).toEqual([{ id: 'old1', label: 'Legacy', value: 'AT', hexSend: false }]);
    // 旧键已清空（globalState update(key, undefined) 即删除），重载不再迁移
    expect(storage.data.get('quickCommands')).toBeUndefined();
    const reg2 = new MonitorRegistry(storage);
    expect(reg2.list()[0].quickCommands).toHaveLength(1);
  });

  it('stores the shared (quickCommandsScope=shared) list independently of monitors', () => {
    const storage = memoryStorage();
    const reg = new MonitorRegistry(storage);
    // 独立键：不触碰各监视器的列表，不触发 metas 事件
    const events: string[] = [];
    const reg2 = new MonitorRegistry(storage, { onMetasChanged: () => events.push('metas') });

    const saved = reg2.setSharedQuickCommands([{ id: 's1', label: 'S', value: 'AT', hexSend: true }]);
    expect(saved).toEqual([{ id: 's1', label: 'S', value: 'AT', hexSend: true }]);

    expect(reg2.getSharedQuickCommands()).toEqual([{ id: 's1', label: 'S', value: 'AT', hexSend: true }]);
    // 各监视器列表不受影响；无 metas 广播（非监视器结构变化）
    expect(reg2.list()[0].quickCommands).toEqual([]);
    expect(events).toEqual([]);

    // 规整：条数上限 12、脏数据剔除
    const overflow = Array.from({ length: 15 }, (_, i) => ({ id: `c${i}`, label: `L${i}`, value: `v${i}` }));
    expect(reg2.setSharedQuickCommands([...overflow, { label: 'no-id', value: 'x' }])).toHaveLength(12);
    expect(reg2.getSharedQuickCommands()[0]).toMatchObject({ id: 'c0' });

    // 另一注册表实例（同存储）读到同一份：多窗口共用一致
    expect(new MonitorRegistry(storage).getSharedQuickCommands()).toHaveLength(12);
    void reg;
  });
});

describe('multi-window registry coexistence (merge-on-save + tombstones + refresh)', () => {
  /** 读存储里的监视器（模拟另一个新窗口加载到的内容） */
  const storedMonitors = (storage: ReturnType<typeof memoryStorage>) =>
    (storage.data.get('monitors') as Array<{ id: string; index: number }>) ?? [];

  it('a stale window saving does not clobber another window\'s additions', () => {
    const storage = memoryStorage();
    const windowA = new MonitorRegistry(storage); // A 先加载（1 个监视器）
    const windowB = new MonitorRegistry(storage); // B 后加载（同 1 个）

    const added = windowA.create('A-new'); // A 新建并保存

    // B 仍持有旧副本（不知晓 A 的新监视器），触发任意保存
    windowB.updateSendHistory(windowB.list()[0].id, ['x']);

    // 修复前：B 整份写回 → A-new 从存储消失；修复后：按 id 合并保留
    expect(storedMonitors(storage).map((m) => m.id)).toContain(added.id);
    expect(storedMonitors(storage)).toHaveLength(2);
  });

  it('a stale window saving does not resurrect a monitor deleted by another window', () => {
    const storage = memoryStorage();
    const windowA = new MonitorRegistry(storage);
    const windowB = new MonitorRegistry(storage);
    const extra = windowA.create('To-delete');
    windowB.refresh(); // B 此刻知晓两个监视器（持陈旧副本的场景）

    windowA.delete(extra.id); // A 删除 + 墓碑

    // B 仍持有含 extra 的副本，触发保存
    windowB.updateSendHistory(windowB.list()[0].id, ['y']);

    // 修复前：B 整份写回 → extra 复活；修复后：墓碑继续剔除
    expect(storedMonitors(storage).map((m) => m.id)).not.toContain(extra.id);
    expect(storedMonitors(storage)).toHaveLength(1);
    // 新窗口加载也不会看到它
    expect(new MonitorRegistry(storage).list()).toHaveLength(1);
  });

  it('refresh() picks up additions and deletions from other windows', () => {
    const storage = memoryStorage();
    const windowA = new MonitorRegistry(storage);
    const windowB = new MonitorRegistry(storage);

    const added = windowA.create('A-add-1');
    windowA.create('A-add-2');
    expect(windowB.refresh()).toBe(true);
    expect(windowB.list().map((m) => m.name)).toEqual(['Serial Monitor1', 'A-add-1', 'A-add-2']);

    windowA.delete(added.id);
    expect(windowB.refresh()).toBe(true);
    expect(windowB.list().map((m) => m.name)).toEqual(['Serial Monitor1', 'A-add-2']);

    // 无变化时刷新返回 false（聚焦轮询的幂等性）
    expect(windowB.refresh()).toBe(false);
  });

  it('concurrent same-index creation in two windows gets a non-conflicting index on save', () => {
    const storage = memoryStorage();
    const windowA = new MonitorRegistry(storage);
    const windowB = new MonitorRegistry(storage);

    windowA.create(); // A: index 2
    windowB.create(); // B 也不知道 A 的新建：也是 index 2 → B 保存时重排
    const indexes = storedMonitors(storage).map((m) => m.index).sort((a, b) => a - b);
    expect(indexes).toEqual([1, 2, 3]);
  });

  it('expired tombstones stop suppressing (TTL propagation window)', () => {
    const storage = memoryStorage();
    const reg = new MonitorRegistry(storage);
    const first = reg.list()[0];
    const second = reg.create('Will-stay');
    reg.delete(second.id);
    // 手工把墓碑时间戳改为 8 天前（超过 7 天 TTL）
    const tombstones = storage.data.get('monitorTombstones') as Array<{ id: string; at: number }>;
    storage.data.set('monitorTombstones', tombstones.map((t) => ({ ...t, at: Date.now() - 8 * 24 * 3600 * 1000 })));

    // 过期墓碑不再过滤；存储里该监视器也早已被剔除（删除即写盘），新窗口只看到 1 个
    const reg2 = new MonitorRegistry(storage);
    expect(reg2.list()).toHaveLength(1);
    expect(reg2.refresh()).toBe(false);
  });
});
