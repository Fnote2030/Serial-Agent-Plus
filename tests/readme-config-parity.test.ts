// 校验 README 第二步的静态 JSON 与 ensureMcpJsonBootstrap 实际写入的一致（防止文档漂移）
import { describe, expect, it } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { ensureMcpJsonBootstrap, getUserMcpJsonPath } from '../packages/serialagent-plus/src/mcp-launcher';

describe('README step-2 config matches the bootstrapped entry', () => {
  it('the documented JSON equals what ensureMcpJsonBootstrap writes', () => {
    const readme = fs.readFileSync(path.resolve(__dirname, '..', 'README.md'), 'utf8');
    const step2 = readme.slice(readme.indexOf('### 第二步'), readme.indexOf('### 第三步'));
    const argsMatch = step2.match(/"args":\s*\[\s*"-e",\s*"((?:[^"\\]|\\.)*)"/);
    expect(argsMatch).toBeTruthy();
    const documentedScript = JSON.parse(`"${argsMatch![1]}"`) as string;

    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'readme-parity-'));
    try {
      expect(ensureMcpJsonBootstrap(
        { globalState: { get: () => undefined, update: () => {} }, logger: { appendLine: () => {} } },
        home,
      )).toBe(true);

      const written = JSON.parse(fs.readFileSync(getUserMcpJsonPath(home), 'utf8'))
        .servers['serialagent-plus'];
      expect(written.type).toBe('stdio');
      expect(written.command).toBe('node');
      expect(written.args[1]).toBe(documentedScript);
      // 仅 VS Code mcp.json 规范内字段：规范外字段（如 startup_timeout_sec）会导致校验告警
      expect(Object.keys(written).sort()).toEqual(['args', 'command', 'type']);
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
    }
  });
});
