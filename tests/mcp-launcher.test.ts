import { describe, expect, it } from 'vitest';
import { ChildProcess, spawn } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { buildBootstrapScript, ensureMcpJsonBootstrap, getUserMcpJsonPath, isVersionAtLeast } from '../packages/serialagent-plus/src/mcp-launcher';

/** 在伪 VS Code 扩展目录下安装一个真实可 require 的 dist/mcp-server.js（极小桩：打印标记并退出） */
function installFakeExtension(fakeRoot: string, version = '9.9.9', variant = '.vscode'): string {
  const dir = path.join(fakeRoot, variant, 'extensions', `fnote2030.serialagent-plus-${version}`);
  fs.mkdirSync(path.join(dir, 'dist'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'dist', 'mcp-server.js'), `process.stdout.write('FAKE_MCP_SERVER_LOADED:' + '${version}');\n`, 'utf8');
  return dir;
}

function runBootstrapScript(homeDir: string): { stdout: string; stderr: string; code: number | null } {
  // 内联脚本在客户端 spawn 的 node 里运行：HOME 指向伪目录，脚本用 os.homedir() 展开
  const proc = spawn(process.execPath, ['-e', buildBootstrapScript()], {
    cwd: homeDir,
    env: { ...process.env, USERPROFILE: homeDir, HOME: homeDir },
  });
  let stdout = '';
  let stderr = '';
  proc.stdout.on('data', (d) => { stdout += d; });
  proc.stderr.on('data', (d) => { stderr += d; });
  return new Promise((resolve) => {
    proc.on('close', (code) => resolve({ stdout, stderr, code }));
  });
}

function createEnv(mcpContent?: string) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-boot-test-'));
  const mcpPath = getUserMcpJsonPath(home);
  fs.mkdirSync(path.dirname(mcpPath), { recursive: true });
  if (mcpContent !== undefined) { fs.writeFileSync(mcpPath, mcpContent, 'utf8'); }
  const lines: string[] = [];
  const state = new Map<string, unknown>();
  const deps = {
    homeDir: home,
    state: {
      get: <T,>(key: string, defaultValue: T): T => (state.has(key) ? (state.get(key) as T) : defaultValue),
      update: (key: string, value: unknown) => { state.set(key, value); },
    },
    logger: { appendLine: (message: string) => { lines.push(message); } },
  };
  const read = () => fs.readFileSync(mcpPath, 'utf8');
  return { home, deps, read, lines, state };
}

describe('mcp.json inline bootstrap (path A, sync-safe)', () => {
  it('bootstraps a fully static entry (node -e <script>), identical on every device', () => {
    const env = createEnv();
    expect(ensureMcpJsonBootstrap(env.deps, env.home)).toBe(true);

    const entry = JSON.parse(env.read()).servers['serialagent-plus'];
    expect(entry.type).toBe('stdio');
    expect(entry.command).toBe('node');
    expect(entry.args[0]).toBe('-e');
    // 跨设备一致性：脚本不含用户名、绝对路径、端口、token
    expect(entry.args[1]).not.toMatch(/C:\\\\Users|\/home\/|AppData|Bearer/);
    expect(entry.args[1]).toContain("'.vscode', '.vscode-insiders', '.vscode-oss'");
    expect(entry.args[1]).toContain('fnote2030.serialagent-plus');
    // 幂等：再次引导不写
    expect(ensureMcpJsonBootstrap(env.deps, env.home)).toBe(false);
  });

  it('migrates legacy entries (http url / launcher file paths) to the inline bootstrap', () => {
    const env = createEnv(JSON.stringify({
      servers: {
        'serialagent-plus': { type: 'http', url: 'http://127.0.0.1:50901/mcp', headers: { Authorization: 'Bearer x' } },
      },
    }));
    expect(ensureMcpJsonBootstrap(env.deps, env.home)).toBe(true);
    const entry = JSON.parse(env.read()).servers['serialagent-plus'];
    expect(entry.type).toBe('stdio');
    expect(entry.args[0]).toBe('-e');
  });

  it('strips non-schema fields (startup_timeout_sec) from an otherwise-current entry', () => {
    // 回归：旧版写入的条目带 Claude 系的 startup_timeout_sec（VS Code 规范外字段，
    // 触发 schema 告警）。脚本相同但整条目比较不等 → 必须重写剔除，而不是跳过
    const env = createEnv(JSON.stringify({
      servers: {
        'serialagent-plus': {
          type: 'stdio',
          command: 'node',
          args: ['-e', buildBootstrapScript()],
          startup_timeout_sec: 15,
        },
      },
    }));
    expect(ensureMcpJsonBootstrap(env.deps, env.home)).toBe(true);
    const entry = JSON.parse(env.read()).servers['serialagent-plus'];
    expect(Object.keys(entry).sort()).toEqual(['args', 'command', 'type']);
    // 迁移后幂等
    expect(ensureMcpJsonBootstrap(env.deps, env.home)).toBe(false);
  });

  it('does not write back once the entry was removed (user deletion / editor migration)', () => {
    // VS Code 1.151+ 的 MCP 管理会把文件式配置"迁移"到托管位置，旧文件条目消失；
    // 一次性写入标记保证我们不再注入，避免每次启动产生重复条目
    const env = createEnv();
    expect(ensureMcpJsonBootstrap(env.deps, env.home)).toBe(true);
    expect(env.state.get('mcpAutoConfigWritten')).toBe(true);

    // 模拟迁移：条目从文件中消失
    env.deps.state.update('x', undefined); // state 仍保持已写标记
    fs.writeFileSync(getUserMcpJsonPath(env.home), JSON.stringify({ servers: {} }), 'utf8');
    expect(ensureMcpJsonBootstrap(env.deps, env.home)).toBe(false);
    expect(JSON.parse(env.read()).servers['serialagent-plus']).toBeUndefined();
    // 反复激活也不写回
    expect(ensureMcpJsonBootstrap(env.deps, env.home)).toBe(false);
    expect(JSON.parse(env.read()).servers['serialagent-plus']).toBeUndefined();
  });

  it('always writes back on VS Code versions without the managed migration (self-heal)', () => {
    // 低于 1.148 的版本没有托管迁移：条目缺失一律写回（用户明确要求的行为）
    const env = createEnv();
    expect(ensureMcpJsonBootstrap({ ...env.deps, vscodeVersion: '1.140.0' }, env.home)).toBe(true);
    expect(env.state.get('mcpAutoConfigWritten')).toBe(true);

    fs.writeFileSync(getUserMcpJsonPath(env.home), JSON.stringify({ servers: {} }), 'utf8');
    expect(ensureMcpJsonBootstrap({ ...env.deps, vscodeVersion: '1.140.0' }, env.home)).toBe(true);
    expect(JSON.parse(env.read()).servers['serialagent-plus'].type).toBe('stdio');
    // 边界版本（恰好等于阈值）仍按可迁移规则：不写回
    fs.writeFileSync(getUserMcpJsonPath(env.home), JSON.stringify({ servers: {} }), 'utf8');
    expect(ensureMcpJsonBootstrap({ ...env.deps, vscodeVersion: '1.148.0' }, env.home)).toBe(false);
  });

  it('compares versions numerically (dictionary order would misjudge 1.0.10)', () => {
    expect(isVersionAtLeast('1.151.0')).toBe(true);
    expect(isVersionAtLeast('1.148.0')).toBe(true); // 边界：恰好等于阈值
    expect(isVersionAtLeast('1.147.9')).toBe(false);
    expect(isVersionAtLeast('1.9.9')).toBe(false);
    expect(isVersionAtLeast('2.0.0')).toBe(true);
    expect(isVersionAtLeast('1.148.1-insider')).toBe(true); // parseInt 截断非数字后缀
  });

  it('still upgrades a stale entry in place even when the written flag is set', () => {
    // 条目还在文件里（只是旧脚本）：原地升级不受一次性标记影响
    const env = createEnv();
    expect(ensureMcpJsonBootstrap(env.deps, env.home)).toBe(true);
    const stale = JSON.parse(env.read());
    stale.servers['serialagent-plus'].args[1] = 'OUTDATED_SCRIPT';
    fs.writeFileSync(getUserMcpJsonPath(env.home), JSON.stringify(stale), 'utf8');

    expect(ensureMcpJsonBootstrap(env.deps, env.home)).toBe(true);
    expect(JSON.parse(env.read()).servers['serialagent-plus'].args[1]).toBe(buildBootstrapScript());
  });

  it('upgrades a stale bootstrap script (older extension build) to the current one', () => {
    // 回归：旧版扩展写入的启动器脚本（字典序排序、仅探测 .vscode）含特征串，
    // 旧的幂等判断（contains 前缀）会误判为最新而跳过——字节级比较必须迁移
    const staleScript = [
      "const fs = require('fs');",
      "const path = require('path');",
      "const extRoot = path.join(require('os').homedir(), '.vscode', 'extensions');",
      "const re = new RegExp('^fnote2030.serialagent-plus-\\\\d+\\\\.\\\\d+\\\\.\\\\d+$');",
      "const candidates = dirs.filter((d) => re.test(d)).sort();",
      "require(path.join(extRoot, candidates[candidates.length - 1], 'dist', 'mcp-server.js'));",
    ].join('\n');
    const env = createEnv(JSON.stringify({
      servers: { 'serialagent-plus': { type: 'stdio', command: 'node', args: ['-e', staleScript] } },
    }));
    expect(ensureMcpJsonBootstrap(env.deps, env.home)).toBe(true);
    const entry = JSON.parse(env.read()).servers['serialagent-plus'];
    expect(entry.args[1]).toBe(buildBootstrapScript());
    // 迁移后再引导：字节一致，幂等不写
    expect(ensureMcpJsonBootstrap(env.deps, env.home)).toBe(false);
  });

  it('inline script resolves ~ and requires the newest installed version (numeric semver order)', async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-boot-e2e-'));
    installFakeExtension(home, '1.0.0');
    installFakeExtension(home, '1.0.9');
    installFakeExtension(home, '1.0.10'); // 多版本共存：必须取最新（字典序会错选 1.0.9）

    const result = await runBootstrapScript(home);
    expect(result.code).toBe(0);
    expect(result.stdout).toBe('FAKE_MCP_SERVER_LOADED:1.0.10');
  });

  it('inline script probes .vscode-insiders when only Insiders has the extension', async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-boot-e2e-'));
    installFakeExtension(home, '2.3.4', '.vscode-insiders');

    const result = await runBootstrapScript(home);
    expect(result.code).toBe(0);
    expect(result.stdout).toBe('FAKE_MCP_SERVER_LOADED:2.3.4');
  });

  it('inline script exits with a clear message when no extension is installed', async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-boot-e2e-'));
    const result = await runBootstrapScript(home);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain('Extension not found');
  });

  it('parses JSONC mcp.json (comments + trailing commas) without altering string contents', () => {
    // 字符串值里的 ", ]" 不能被尾逗号剥离误改写（回归：旧实现用全文正则）
    const env = createEnv([
      '{ // line comment',
      '  "servers": {',
      '    "other": { "type": "stdio", "args": ["AT+X, ]", ] },',
      '  }, /* block comment */',
      '}',
    ].join('\n'));
    expect(ensureMcpJsonBootstrap(env.deps, env.home)).toBe(true);
    const parsed = JSON.parse(env.read());
    expect(parsed.servers.other.args[0]).toBe('AT+X, ]');
    expect(parsed.servers['serialagent-plus'].args[0]).toBe('-e');
  });

  it('userDir override targets the given User directory (Insiders/VSCodium/portable)', () => {
    const env = createEnv();
    const custom = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-userdir-'));
    expect(ensureMcpJsonBootstrap({ ...env.deps, userDir: custom }, env.home)).toBe(true);
    expect(fs.existsSync(path.join(custom, 'mcp.json'))).toBe(true);
    // 未覆盖的默认路径不受影响（createEnv 只建目录不建文件）
    expect(fs.existsSync(getUserMcpJsonPath(env.home))).toBe(false);
  });

  it('real dist bundle still starts over stdio (spawn dist/mcp-server.js directly)', async () => {
    // 真实产物回归：扩展 bundle 存在时，spawn 初始化握手成功
    const extPath = path.resolve(__dirname, '..', 'packages', 'serialagent-plus', 'dist', 'mcp-server.js');
    if (!fs.existsSync(extPath)) {
      return; // 未构建时跳过（pack.js 构建后存在）
    }
    const proc: ChildProcess = spawn(process.execPath, [extPath]);
    let out = '';
    proc.stdout!.on('data', (d) => { out += d; });
    proc.stdin!.write(`{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-03-26","capabilities":{},"clientInfo":{"name":"probe","version":"0"}}}\n`);
    await new Promise((resolve) => setTimeout(resolve, 800));
    proc.kill();
    expect(out).toContain('serialagent-plus-mcp');
  });
});
