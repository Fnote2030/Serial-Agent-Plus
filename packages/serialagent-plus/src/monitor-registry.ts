import * as crypto from 'crypto';
import { DEFAULT_CONFIG, SerialConfig } from './types';

/** 触发模式发送规则：接收行包含触发内容 → 延时发送回复 */
export interface TriggerRule {
  /** 稳定标识（面板固定 10 行，按行号 t1..t10） */
  id: string;
  /** 是否生效 */
  enabled: boolean;
  /** true = 触发与回复都按 HEX 字节解释；false = 字符（文本） */
  hex: boolean;
  /** 触发内容：接收行包含该内容即触发（HEX 模式按字节序列包含比较） */
  trigger: string;
  /** 回复内容：触发后经延时发送（HEX 模式为 hex 字节串） */
  reply: string;
  /** 触发后延时回复时间（ms，0 = 立即） */
  delayMs: number;
  /** 注释（仅标注用途，不参与匹配与发送） */
  comment: string;
}

/** 顺序发送行：按 order 升序执行，0 = 不参与顺序发送（仅单击发送） */
export interface SequenceRow {
  /** 顺序号（0 = 不参与顺序发送；非 0 升序执行，同号保持录入顺序） */
  order: number;
  /** true = 数据按 HEX 字节发送 */
  hex: boolean;
  /** 发送数据（HEX 模式为 hex 字节串） */
  data: string;
  /** 发送该行后等待的延时（ms，0 = 立即发下一行） */
  delayMs: number;
  /** 注释（仅标注用途，不发送） */
  comment: string;
}

/** 快捷指令：一键发送的预置内容 */
export interface QuickCommand {
  id: string;
  label: string;
  value: string;
  hexSend?: boolean;
}

/** 单个 Serial Monitor 的元数据（不含运行时状态，可整体持久化） */
export interface MonitorMeta {
  /** 内部稳定 id（uuid），消息路由用，永不变 */
  id: string;
  /** 序号 1..10，系统分配（最小空闲复用），删除后释放 */
  index: number;
  /** 显示名，用户可重命名，全局唯一 */
  name: string;
  /** 该监视器独立的串口配置 */
  config: SerialConfig;
  /** 该监视器独立的发送历史 */
  sendHistory: string[];
  /** 该监视器独立的触发发送规则（≤ 20 行） */
  triggers: TriggerRule[];
  /** 该监视器独立的顺序发送行（≤ 20 行） */
  sequences: SequenceRow[];
  /** 该监视器独立的快捷指令（≤ 12 条） */
  quickCommands: QuickCommand[];
}

/** Registry 持久化适配器（globalState 或测试用内存实现） */
export interface MonitorStorage {
  get<T>(key: string, defaultValue: T): T;
  update(key: string, value: unknown): Thenable<void> | void;
}

export interface RegistryEvents {
  /** 元数据增删改名后触发（不含 config 内容变化） */
  onMetasChanged?: () => void;
}

export const MAX_MONITORS = 10;
export const MAX_TRIGGER_RULES = 20;
export const MAX_SEQUENCE_ROWS = 20;
export const MAX_QUICK_COMMANDS = 12;
const MONITORS_KEY = 'monitors';
const LEGACY_CONFIG_KEY = 'serialConfig';
const LEGACY_SEND_HISTORY_KEY = 'sendHistory';
/** 旧全局快捷指令键（多监视器共用一份），迁移入各监视器后删除 */
const LEGACY_QUICK_COMMANDS_KEY = 'quickCommands';
/** shared 模式的全局快捷指令键（quickCommandsScope=shared 时所有监视器共用） */
const SHARED_QUICK_COMMANDS_KEY = 'sharedQuickCommands';
/**
 * 多窗口删除墓碑：本窗口删除的监视器 id + 时间戳。
 * 其他窗口可能持有含该监视器的陈旧内存副本（保存时会整体写回），墓碑让
 * 各窗口的合并保存继续剔除它；TTL 后清理（足够所有活跃窗口完成传播）。
 */
const TOMBSTONES_KEY = 'monitorTombstones';
const TOMBSTONE_TTL_MS = 7 * 24 * 60 * 60 * 1000;

function defaultName(index: number): string {
  return `Serial Monitor${index}`;
}

/** 规整触发规则：裁剪条数/字段长度、钳制延时、布尔强转（脏数据不落盘；不补默认行） */
export function normalizeTriggerRules(input: unknown): TriggerRule[] {
  if (!Array.isArray(input)) { return []; }
  return input.slice(0, MAX_TRIGGER_RULES).map((raw, i) => {
    const row = (raw ?? {}) as Partial<TriggerRule>;
    const delayMs = Math.floor(Number(row.delayMs));
    return {
      id: typeof row.id === 'string' && row.id ? row.id : `t${i + 1}`,
      enabled: row.enabled === true,
      hex: row.hex === true,
      trigger: typeof row.trigger === 'string' ? row.trigger.slice(0, 256) : '',
      reply: typeof row.reply === 'string' ? row.reply.slice(0, 4096) : '',
      delayMs: Number.isFinite(delayMs) && delayMs > 0 ? Math.min(600000, delayMs) : 0,
      comment: typeof row.comment === 'string' ? row.comment.slice(0, 128) : '',
    };
  });
}

/** 规整顺序发送行：裁剪条数/字段长度、钳制顺序号与延时（0 = 不参与顺序发送） */
export function normalizeSequenceRows(input: unknown): SequenceRow[] {
  if (!Array.isArray(input)) { return []; }
  return input.slice(0, MAX_SEQUENCE_ROWS).map((raw) => {
    const row = (raw ?? {}) as Partial<SequenceRow>;
    const order = Math.floor(Number(row.order));
    const delayMs = Math.floor(Number(row.delayMs));
    return {
      order: Number.isFinite(order) && order > 0 ? Math.min(999, order) : 0,
      hex: row.hex === true,
      data: typeof row.data === 'string' ? row.data.slice(0, 4096) : '',
      delayMs: Number.isFinite(delayMs) && delayMs > 0 ? Math.min(600000, delayMs) : 0,
      comment: typeof row.comment === 'string' ? row.comment.slice(0, 128) : '',
    };
  });
}

/** 规整快捷指令：裁剪条数/字段长度（脏数据不落盘） */
export function normalizeQuickCommands(input: unknown): QuickCommand[] {
  if (!Array.isArray(input)) { return []; }
  return input.slice(0, MAX_QUICK_COMMANDS).map((raw) => {
    const row = (raw ?? {}) as Partial<QuickCommand>;
    return {
      id: typeof row.id === 'string' && row.id ? row.id : '',
      label: typeof row.label === 'string' ? row.label.slice(0, 64) : '',
      value: typeof row.value === 'string' ? row.value.slice(0, 4096) : '',
      hexSend: row.hexSend === true,
    };
  }).filter((row) => row.id && row.label && row.value);
}

/**
 * 多 Serial Monitor 注册表（纯逻辑，不含 UI/串口运行时）。
 * - index 与默认 name 均按"最小空闲"独立分配（1..10）
 * - 重命名只改 name，index 终身不变
 * - 最少保留 1 个，最多 10 个
 */
export class MonitorRegistry {
  private _metas: MonitorMeta[] = [];
  /** 删除墓碑：id → 删除时间戳（多窗口删除传播用） */
  private _tombstones: Map<string, number> = new Map();

  constructor(
    private readonly _storage: MonitorStorage,
    private readonly _events: RegistryEvents = {},
  ) {
    this._load();
  }

  /** 当前监视器列表（按 index 升序） */
  list(): MonitorMeta[] {
    return [...this._metas].sort((a, b) => a.index - b.index);
  }

  get(id: string): MonitorMeta | undefined {
    return this._metas.find((m) => m.id === id);
  }

  count(): number {
    return this._metas.length;
  }

  canCreate(): boolean {
    return this._metas.length < MAX_MONITORS;
  }

  canDelete(): boolean {
    return this._metas.length > 1;
  }

  /** 按 index 或 name 解析（name 大小写不敏感），供 MCP/命令寻址 */
  resolve(ref: number | string): MonitorMeta | undefined {
    const trimmed = typeof ref === 'string' ? ref.trim() : ref;
    if (typeof trimmed === 'number' || /^\d+$/.test(String(trimmed))) {
      const index = Number(trimmed);
      return this._metas.find((m) => m.index === index);
    }
    const lower = String(trimmed).toLowerCase();
    return this._metas.find((m) => m.name.toLowerCase() === lower);
  }

  /** 新建监视器：分配最小空闲 index 与默认名，返回新元数据 */
  create(name?: string): MonitorMeta {
    if (!this.canCreate()) {
      throw new Error(`Monitor limit reached (${MAX_MONITORS})`);
    }
    const index = this._smallestFreeIndex();
    // 默认名跟随分配的序号（Serial Monitor{index}）：序号与名字保持对应，
    // 重建/删除后不再出现"1=Serial Monitor2"这类错位（名字被其他监视器
    // 占用时按序号顺延，仍保证唯一）
    let finalName = (name ?? '').trim() || defaultName(index);
    if (this._nameTaken(finalName)) {
      finalName = this._smallestFreeDefaultName();
    }
    if (this._nameTaken(finalName)) {
      throw new Error(`Name already in use: ${finalName}`);
    }
    const meta: MonitorMeta = {
      id: crypto.randomUUID(),
      index,
      name: finalName,
      config: { ...DEFAULT_CONFIG },
      sendHistory: [],
      triggers: [],
      sequences: [],
      quickCommands: [],
    };
    this._metas.push(meta);
    this._save();
    return meta;
  }

  /** 删除监视器（静默；连接中的断开由调用方在删除前完成） */
  delete(id: string): void {
    if (!this.canDelete()) {
      throw new Error('At least one monitor must remain');
    }
    const before = this._metas.length;
    this._metas = this._metas.filter((m) => m.id !== id);
    if (this._metas.length === before) {
      throw new Error(`Monitor not found: ${id}`);
    }
    // 墓碑：让其他持有陈旧副本的窗口在合并保存时不再复活该监视器
    this._tombstones.set(id, Date.now());
    this._save();
  }

  /** 重命名（唯一性 + 非空校验；index 不变） */
  rename(id: string, name: string): MonitorMeta {
    const meta = this.get(id);
    if (!meta) {
      throw new Error(`Monitor not found: ${id}`);
    }
    const trimmed = name.trim();
    if (!trimmed) {
      throw new Error('Name must not be empty');
    }
    if (trimmed.length > 64) {
      throw new Error('Name too long (max 64 chars)');
    }
    if (this._metas.some((m) => m.id !== id && m.name.toLowerCase() === trimmed.toLowerCase())) {
      throw new Error(`Name already in use: ${trimmed}`);
    }
    meta.name = trimmed;
    this._save();
    return meta;
  }

  /** 更新某监视器配置（浅合并）并持久化 */
  updateConfig(id: string, partial: Partial<SerialConfig>): SerialConfig {
    const meta = this.get(id);
    if (!meta) {
      throw new Error(`Monitor not found: ${id}`);
    }
    Object.assign(meta.config, partial);
    this._save();
    return { ...meta.config };
  }

  /** 更新某监视器发送历史并持久化 */
  updateSendHistory(id: string, history: string[]): void {
    const meta = this.get(id);
    if (!meta) {
      return;
    }
    meta.sendHistory = history.slice(-50);
    this._save();
  }

  /** 更新某监视器触发发送规则并持久化（最多 20 行，字段已规整） */
  updateTriggers(id: string, rules: TriggerRule[]): TriggerRule[] {
    const meta = this.get(id);
    if (!meta) {
      return [];
    }
    meta.triggers = normalizeTriggerRules(rules);
    this._save();
    return meta.triggers.map((rule) => ({ ...rule }));
  }

  /**
   * 更新某监视器顺序发送行并持久化（最多 20 行，字段已规整）。
   * @returns 行列表 + 结构是否变化（顺序号/HEX/数据/行数增删改会打断运行中的序列；
   * 注释/延时编辑不打断——运行中的序列用启动时的行快照继续）
   */
  updateSequences(id: string, rows: SequenceRow[]): { rows: SequenceRow[]; structuralChange: boolean } {
    const meta = this.get(id);
    if (!meta) {
      return { rows: [], structuralChange: false };
    }
    const before = meta.sequences;
    meta.sequences = normalizeSequenceRows(rows);
    this._save();
    // 结构比较只含影响执行的字段（顺序号/HEX/数据/行数）；注释与延时编辑不打断运行
    const shape = (rows: SequenceRow[]) => JSON.stringify(rows.map(({ order, hex, data }) => ({ order, hex, data })));
    return {
      rows: meta.sequences.map((row) => ({ ...row })),
      structuralChange: shape(meta.sequences) !== shape(before),
    };
  }

  /** 更新某监视器快捷指令并持久化（最多 12 条，字段已规整） */
  updateQuickCommands(id: string, commands: QuickCommand[]): QuickCommand[] {
    const meta = this.get(id);
    if (!meta) {
      return [];
    }
    meta.quickCommands = normalizeQuickCommands(commands);
    this._save();
    return meta.quickCommands.map((command) => ({ ...command }));
  }

  /** 读取全局（共用）快捷指令（quickCommandsScope=shared 模式的数据源） */
  getSharedQuickCommands(): QuickCommand[] {
    const saved = normalizeQuickCommands(this._storage.get<unknown>(SHARED_QUICK_COMMANDS_KEY, []));
    return saved.map((command) => ({ ...command }));
  }

  /** 更新全局（共用）快捷指令并持久化（最多 12 条，字段已规整） */
  setSharedQuickCommands(commands: QuickCommand[]): QuickCommand[] {
    const saved = normalizeQuickCommands(commands);
    void this._storage.update(SHARED_QUICK_COMMANDS_KEY, saved);
    return saved.map((command) => ({ ...command }));
  }

  /** 标题展示格式：1=Serial Monitor1 */
  static displayLabel(meta: MonitorMeta): string {
    return `${meta.index}=${meta.name}`;
  }

  private _smallestFreeIndex(): number {
    const used = new Set(this._metas.map((m) => m.index));
    for (let i = 1; i <= MAX_MONITORS; i++) {
      if (!used.has(i)) { return i; }
    }
    throw new Error('No free index');
  }

  private _nameTaken(name: string): boolean {
    const lower = name.toLowerCase();
    return this._metas.some((m) => m.name.toLowerCase() === lower);
  }

  /** 最小空闲默认名：Serial Monitor1..10 中第一个未被占用的 */
  private _smallestFreeDefaultName(): string {
    for (let i = 1; i <= MAX_MONITORS; i++) {
      const name = defaultName(i);
      if (!this._nameTaken(name)) { return name; }
    }
    throw new Error('No free default name');
  }

  /**
   * 合并保存（多窗口防覆盖）：保存前重读存储按 id 合并——
   * - 本窗口内存副本对它持有的监视器权威（编辑以本窗为准）
   * - 存储中本窗没有的监视器 = 其他窗口新增 → 保留（冲突 index 顺延重排）
   * - 墓碑中的 id（本窗或他窗删除）→ 剔除
   * 单窗口行为不变（存储与内存一致时合并结果 = 原内存副本）。
   */
  private _save(): void {
    // 先并入他窗写入存储的墓碑：他窗删除的监视器，本窗陈旧内存副本也不得复活
    this._mergeStoredTombstones();
    const memoryIds = new Set(this._metas.map((m) => m.id));
    const persisted = this._readPersisted();
    const merged: MonitorMeta[] = this._metas.filter((m) => !this._tombstones.has(m.id));
    const usedIndexes = new Set(merged.map((m) => m.index));
    for (const meta of persisted) {
      if (merged.length >= MAX_MONITORS) { break; }
      if (memoryIds.has(meta.id) || this._tombstones.has(meta.id)) { continue; }
      // 其他窗口新增：index 冲突（两窗并发各建一个同号监视器）时顺延重排
      let index = meta.index;
      if (usedIndexes.has(index)) {
        index = 1;
        while (usedIndexes.has(index) && index <= MAX_MONITORS) { index++; }
      }
      usedIndexes.add(index);
      merged.push({ ...meta, index });
    }
    void this._storage.update(MONITORS_KEY, merged);
    this._persistTombstones();
    this._events.onMetasChanged?.();
  }

  /** 从存储读取并规整监视器（保存前合并/聚焦刷新共用；不修改内存） */
  private _readPersisted(): MonitorMeta[] {
    const saved = this._storage.get<MonitorMeta[] | null>(MONITORS_KEY, null);
    if (!Array.isArray(saved)) { return []; }
    return saved
      .filter((m) => m && m.id && typeof m.index === 'number' && typeof m.name === 'string')
      .map((m) => ({
        ...m,
        // logBufferKB 是全局设置：忽略旧版 per-monitor 落盘值（占位默认值，
        // 实际生效值由 host.updateLogBufferKB 按工作区设置统一应用）
        config: { ...DEFAULT_CONFIG, ...(m.config ?? {}), logBufferKB: DEFAULT_CONFIG.logBufferKB },
        sendHistory: Array.isArray(m.sendHistory) ? m.sendHistory : [],
        triggers: normalizeTriggerRules(m.triggers),
        sequences: normalizeSequenceRows(m.sequences),
        quickCommands: normalizeQuickCommands(m.quickCommands),
      }));
  }

  /**
   * 多窗口同步：从存储重载监视器（窗口聚焦时由宿主调用）。
   * 存储为他窗与本窗合并保存后的最新结果；返回是否有变化。
   */
  refresh(): boolean {
    const stored = this._readPersisted().filter((m) => !this._tombstones.has(m.id));
    if (stored.length === 0) { return false; } // 存储异常/空：保持现状
    // 合并他窗墓碑（他窗删除的监视器已不在存储里；墓碑防止本窗陈旧副本下次保存时复活）
    this._mergeStoredTombstones();
    const before = this._signature();
    this._metas = stored;
    return this._signature() !== before;
  }

  /** 并入存储中他窗记录的墓碑（本地已有则保留本地时间戳） */
  private _mergeStoredTombstones(): void {
    for (const { id, at } of this._readTombstoneEntries()) {
      if (!this._tombstones.has(id)) { this._tombstones.set(id, at); }
    }
  }

  private _signature(): string {
    return JSON.stringify([...this._metas].sort((a, b) => a.index - b.index));
  }

  /** 读取存储中的墓碑条目（已剔除过期项） */
  private _readTombstoneEntries(): Array<{ id: string; at: number }> {
    const raw = this._storage.get<Array<{ id?: unknown; at?: unknown }>>(TOMBSTONES_KEY, []);
    if (!Array.isArray(raw)) { return []; }
    const now = Date.now();
    return raw
      .filter((e) => e && typeof e.id === 'string' && typeof e.at === 'number' && now - e.at < TOMBSTONE_TTL_MS)
      .map((e) => ({ id: e.id as string, at: e.at as number }));
  }

  /** 墓碑落盘：本窗 + 存储中的他窗条目合并，剔除过期 */
  private _persistTombstones(): void {
    const merged = new Map(this._tombstones);
    for (const { id, at } of this._readTombstoneEntries()) {
      if (!merged.has(id)) { merged.set(id, at); }
    }
    const now = Date.now();
    for (const [id, at] of [...merged]) {
      if (now - at >= TOMBSTONE_TTL_MS) { merged.delete(id); }
    }
    this._tombstones = merged;
    const entries = [...merged.entries()]
      .map(([id, at]) => ({ id, at }))
      .sort((a, b) => a.at - b.at);
    void this._storage.update(TOMBSTONES_KEY, entries);
  }

  /** 读取持久化数据；无 monitors 记录时从旧单监视器配置迁移 */
  private _load(): void {
    // 墓碑先于监视器加载：防止他窗陈旧保存复活的监视器在本窗也复活
    for (const { id, at } of this._readTombstoneEntries()) {
      this._tombstones.set(id, at);
    }
    const saved = this._storage.get<MonitorMeta[] | null>(MONITORS_KEY, null);
    if (Array.isArray(saved) && saved.length > 0) {
      const persisted = this._readPersisted();
      const live = persisted.filter((m) => !this._tombstones.has(m.id));
      // 墓碑全部滤空（异常数据）时以存储为准，维持"至少 1 个监视器"不变量
      this._metas = live.length > 0 ? live : persisted;
      this._migrateLegacyQuickCommands();
      return;
    }
    // 迁移：旧单监视器 serialConfig + sendHistory → 1=Serial Monitor1
    const legacy = this._storage.get<Partial<SerialConfig> | null>(LEGACY_CONFIG_KEY, null);
    const legacyHistory = this._storage.get<string[]>(LEGACY_SEND_HISTORY_KEY, []);
    const legacyQuickCommands = normalizeQuickCommands(this._storage.get<unknown>(LEGACY_QUICK_COMMANDS_KEY, []));
    this._metas = [{
      id: crypto.randomUUID(),
      index: 1,
      name: defaultName(1),
      // logBufferKB 同上：全局设置，占位默认值
      config: { ...DEFAULT_CONFIG, ...(legacy ?? {}), logBufferKB: DEFAULT_CONFIG.logBufferKB },
      sendHistory: Array.isArray(legacyHistory) ? legacyHistory.slice(-50) : [],
      triggers: [],
      sequences: [],
      quickCommands: legacyQuickCommands,
    }];
    void this._storage.update(MONITORS_KEY, this._metas);
    if (legacyQuickCommands.length > 0) {
      void this._storage.update(LEGACY_QUICK_COMMANDS_KEY, undefined);
    }
  }

  /** 旧全局快捷指令（多监视器共用一份）迁移入第一个监视器并删除旧键 */
  private _migrateLegacyQuickCommands(): void {
    const legacy = this._storage.get<unknown>(LEGACY_QUICK_COMMANDS_KEY, null);
    if (!Array.isArray(legacy) || legacy.length === 0) { return; }
    const first = this.list()[0];
    if (first && first.quickCommands.length === 0) {
      first.quickCommands = normalizeQuickCommands(legacy);
      this._save();
    }
    void this._storage.update(LEGACY_QUICK_COMMANDS_KEY, undefined);
  }
}
