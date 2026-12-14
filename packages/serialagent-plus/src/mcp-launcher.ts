/**
 * mcp.json 引导（路径 A 最终形态）：条目 **完全静态、跨设备同步零冲突**。
 *
 * 形态：
 *   command: "node"
 *   args: ["-e", "<内联引导脚本>"]
 *
 * 内联脚本（跨设备完全相同，不含任何用户名/绝对路径/端口/token）：
 *   1. 展开 os.homedir()，依次探测 ~/.vscode / ~/.vscode-insiders / ~/.vscode-oss
 *      三个扩展根（稳定版 / Insiders / VSCodium；静态探测，跨设备一致）；
 *   2. 在其中找 fnote2030.serialagent-plus-<版本> 目录，按语义化版本数值排序取最新
 *      （字典序会把 1.0.10 排在 1.0.9 之前，多版本共存会选错）；
 *   3. require 其 dist/mcp-server.js（MCP SDK + 工具定义，随 VSIX 分发）。
 *
 * 机器相关信息（端口/token）由 stdio 进程运行时读 ~/.serialagent-plus/bridge.json
 * （本机 Bridge、本机 token），跨设备天然隔离；Bridge 未运行时返回明确的
 * "请先打开 VS Code"错误，Bridge 启动后自动恢复。
 *
 * 同步安全性：两台设备的 mcp.json 条目字符串完全一致 → Settings Sync 无论怎么
 * 覆盖都是同一个值 → 零冲突、零纠偏。
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

const SERVER_KEY = 'serialagent-plus';
/** 扩展 ID（版本目录前缀：fnote2030.serialagent-plus-<version>）；同时也是幂等判断的特征串 */
const EXTENSION_DIR_PREFIX = 'fnote2030.serialagent-plus';

/**
 * 生成内联引导脚本（跨设备一致；按行拼接保证可读且转义安全）。
 * 脚本在 MCP 客户端 spawn 的 node 进程里运行，只做：展开 home → 找最新版本目录 → require。
 */
export function buildBootstrapScript(): string {
  return [
    `const fs = require('fs');`,
    `const path = require('path');`,
    `const home = require('os').homedir();`,
    `// 扩展根候选：稳定版 / Insiders / VSCodium（静态探测，跨设备一致）`,
    `const roots = ['.vscode', '.vscode-insiders', '.vscode-oss'].map((d) => path.join(home, d, 'extensions'));`,
    `const re = new RegExp('^${EXTENSION_DIR_PREFIX}-(\\\\d+)\\\\.(\\\\d+)\\\\.(\\\\d+)$');`,
    `let candidates = [];`,
    `for (const extRoot of roots) {`,
    `  let dirs = [];`,
    `  try { dirs = fs.readdirSync(extRoot); } catch (err) {}`,
    `  for (const d of dirs) {`,
    `    const m = re.exec(d);`,
    `    if (m) { candidates.push({ extRoot, dir: d, v: [Number(m[1]), Number(m[2]), Number(m[3])] }); }`,
    `  }`,
    `}`,
    `// 语义化版本数值排序（字典序会把 1.0.10 排在 1.0.9 之前，选错旧版本）`,
    `candidates.sort((a, b) => {`,
    `  for (let i = 0; i < 3; i++) {`,
    `    const diff = a.v[i] - b.v[i];`,
    `    if (diff) { return diff; }`,
    `  }`,
    `  return 0;`,
    `});`,
    `if (candidates.length === 0) {`,
    `  console.error('[Serial Agent Plus] Extension not found under ' + roots.join(' ; ') + '. Install the extension or open VS Code once.');`,
    `  process.exit(1);`,
    `}`,
    `const latest = candidates[candidates.length - 1];`,
    `try {`,
    `  require(path.join(latest.extRoot, latest.dir, 'dist', 'mcp-server.js'));`,
    `} catch (err) {`,
    `  console.error('[Serial Agent Plus] MCP server failed to start: ' + (err && err.message ? err.message : err));`,
    `  process.exit(1);`,
    `}`,
  ].join('\n');
}

export interface McpJsonDeps {
  logger: { appendLine(message: string): void };
  /** 用户主目录（默认 os.homedir()；测试注入临时目录） */
  homeDir?: string;
  /** VS Code User 目录（含 mcp.json）。缺省按平台标准布局推导；
   * 扩展宿主应传 context.globalStorageUri 向上两级（覆盖 Insiders/VSCodium/便携模式） */
  userDir?: string;
}

/** 用户级 mcp.json 路径（userDir 优先；否则按平台标准布局：Windows / macOS / Linux 的 VS Code 用户目录） */
export function getUserMcpJsonPath(homeDir: string = os.homedir(), userDir?: string): string {
  if (userDir) {
    return path.join(userDir, 'mcp.json');
  }
  if (process.platform === 'darwin') {
    return path.join(homeDir, 'Library', 'Application Support', 'Code', 'User', 'mcp.json');
  }
  if (process.platform !== 'win32') {
    return path.join(homeDir, '.config', 'Code', 'User', 'mcp.json');
  }
  return path.join(homeDir, 'AppData', 'Roaming', 'Code', 'User', 'mcp.json');
}

/**
 * 引导 mcp.json 的静态条目（幂等）：
 * - 条目缺失：写入（command=node + 内联引导脚本）；
 * - 条目已与本方案一致（含引导脚本特征）：不动（sync 同步值相同，零冲突）；
 * - 条目是旧形态（如 http url、指向启动器文件的路径）：改写为新形态（一次性迁移）。
 */
export function ensureMcpJsonBootstrap(deps: McpJsonDeps, homeDir: string = os.homedir()): boolean {
  const filePath = getUserMcpJsonPath(homeDir, deps.userDir);
  const entry = {
    type: 'stdio',
    command: 'node',
    args: ['-e', buildBootstrapScript()],
    startup_timeout_sec: 15,
  };

  let file: any;
  try {
    file = JSON.parse(stripJsonComments(fs.readFileSync(filePath, 'utf8')));
  } catch (err) {
    if (!fs.existsSync(filePath)) {
      file = { servers: {} };
    } else {
      deps.logger.appendLine(`[Serial Agent Plus MCP] mcp.json unreadable, skip bootstrap: ${err instanceof Error ? err.message : String(err)}`);
      return false;
    }
  }

  const servers = (file.servers && typeof file.servers === 'object' ? file.servers : {}) as Record<string, any>;
  const existing = servers[SERVER_KEY];

  // 幂等：条目与本方案当前形态完全一致（脚本逐字节相等）则不动。
  // 字节级比较保证旧版本写入的启动器脚本（字典序排序/单扩展根等旧形态）
  // 在扩展升级后被迁移为当前脚本，而不是被"含特征串即跳过"误判为最新
  const args = Array.isArray(existing?.args) ? existing.args : [];
  const isAlreadyBootstrapped = existing?.type === 'stdio'
    && existing?.command === 'node'
    && args.length === 2
    && args[0] === '-e'
    && args[1] === entry.args[1];
  if (isAlreadyBootstrapped) {
    return false;
  }

  deps.logger.appendLine(`[Serial Agent Plus MCP] mcp.json ${existing === undefined ? 'bootstrapped' : 'migrated'}: ${SERVER_KEY} -> node -e <bootstrap>`);
  servers[SERVER_KEY] = entry;

  try {
    const dir = path.dirname(filePath);
    if (!fs.existsSync(dir)) { fs.mkdirSync(dir, { recursive: true }); }
    fs.writeFileSync(filePath, `${JSON.stringify({ ...file, servers }, null, 2)}\n`, 'utf8');
    return true;
  } catch (err) {
    deps.logger.appendLine(`[Serial Agent Plus MCP] mcp.json write failed: ${err instanceof Error ? err.message : String(err)}`);
    return false;
  }
}

/**
 * 去掉 JSONC 注释与尾逗号的最小实现（mcp.json 官方允许注释）。
 * 两段都字符串感知：字符串字面量里的 `//`、`/*`、`, }`、`, ]` 均不受影响。
 */
function stripJsonComments(text: string): string {
  // 第一段：去注释（字符串内的注释符号不处理）
  let noComments = '';
  let inString = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      noComments += ch;
      if (ch === '\\' && i + 1 < text.length) { noComments += text[i + 1]; i++; }
      else if (ch === '"') { inString = false; }
      continue;
    }
    if (ch === '"') { inString = true; noComments += ch; continue; }
    if (ch === '/' && text[i + 1] === '/') {
      while (i < text.length && text[i] !== '\n') { i++; }
      continue;
    }
    if (ch === '/' && text[i + 1] === '*') {
      i += 2;
      while (i < text.length && !(text[i] === '*' && text[i + 1] === '/')) { i++; }
      i++;
      continue;
    }
    noComments += ch;
  }
  // 第二段：去尾逗号（仅当逗号后到闭合 } / ] 之间只有空白时才删；
  // 不能用全文正则——字符串内容里的 ", ]" 会被误改写）
  let out = '';
  inString = false;
  for (let i = 0; i < noComments.length; i++) {
    const ch = noComments[i];
    if (inString) {
      out += ch;
      if (ch === '\\' && i + 1 < noComments.length) { out += noComments[i + 1]; i++; }
      else if (ch === '"') { inString = false; }
      continue;
    }
    if (ch === '"') { inString = true; out += ch; continue; }
    if (ch === ',') {
      let j = i + 1;
      while (j < noComments.length && /\s/.test(noComments[j])) { j++; }
      if (noComments[j] === '}' || noComments[j] === ']') { continue; }
    }
    out += ch;
  }
  return out;
}
