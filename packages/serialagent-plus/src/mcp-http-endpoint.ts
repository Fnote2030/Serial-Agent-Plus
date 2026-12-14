/**
 * MCP over Streamable HTTP — 把 MCP 服务并入 Bridge 进程（零独立进程）。
 *
 * 架构：MCP 客户端 --HTTP--> Bridge /mcp（本模块）→ registerTools 定义的工具
 * → 绑定本 Bridge 实例的回环 requester（内存 port/token 的 127.0.0.1 HTTP 请求，
 * 不读磁盘发现文件——多窗口时发现文件是"最后写入者获胜"，会把调用路由到
 * 别的窗口的 Bridge）。
 *
 * - 复用 packages/serialagent-plus-mcp 的工具定义（registerTools）：
 *   stdio 版与 HTTP 版工具列表/参数永远一致，单一事实来源
 * - 无状态模式（sessionIdGenerator: undefined）：不维护会话，
 *   每个请求自含 Initialize + 调用，Bridge 重启对客户端透明
 * - 认证：Bridge 已有的 Bearer token 中间件先行校验（本模块不重复鉴权）
 * - 客户端配置（VS Code / Claude / Cursor 等支持 Streamable HTTP 的客户端）：
 *   url: http://127.0.0.1:<port>/mcp
 *   headers: { "Authorization": "Bearer <bridge.json 里的 token>" }
 */

import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import type { IncomingMessage, ServerResponse } from 'http';

/** 工具调用 requester 形状（与 ToolBridgeRequester 对应，require 转型用） */
type BridgeRequester = (
  method: 'GET' | 'POST' | 'DELETE',
  apiPath: string,
  body?: object,
  timeoutMs?: number,
) => Promise<unknown>;

// 本模块以库身份复用 MCP 工具定义：require 前显式 opt-out 其 stdio 自启动，
// 否则扩展宿主/测试进程里会挂接 process.stdin 启动一个 stdio MCP 服务器。
process.env.SERIALAGENT_PLUS_MCP_AUTOSTART = '0';
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { registerTools, createBridgeRequester } = require('@fnote2030/serialagent-plus-mcp') as {
  registerTools: (targetServer: { tool: unknown }, requester?: BridgeRequester) => void;
  createBridgeRequester: (resolveConnection: () => { port: number; token: string }) => BridgeRequester;
};

export interface McpMountOptions {
  /** serverInfo 用版本号（与扩展版本一致） */
  version: string;
  /** 请求日志（进 Bridge Output 频道） */
  logger: { appendLine(message: string): void };
  /** 工具调用的 Bridge 连接解析（每次调用时解析；绑定本实例的内存 port/token） */
  connection: () => { port: number; token: string };
}

/**
 * MCP 端点挂载器（Streamable HTTP 无状态模式）。
 *
 * SDK 的 McpServer/Protocol 同一时刻只支持一个 transport：按官方无状态模式，
 * 每个请求独立创建 server + transport，响应结束后关闭。registerTools 只做
 * 工具定义注册（无 I/O），按请求重建的代价可忽略。
 */
export class McpHttpEndpoint {
  private readonly _version: string;
  private readonly _logger: { appendLine(message: string): void };
  private readonly _connection: () => { port: number; token: string };
  private _disposed = false;

  constructor(options: McpMountOptions) {
    this._version = options.version;
    this._logger = options.logger;
    this._connection = options.connection;
  }

  /** 按请求构建独立的 McpServer（工具定义单一来源：registerTools） */
  private _createServer(): McpServer {
    const server = new McpServer({ name: 'serialagent-plus', version: this._version });
    // 工具调用绑定本 Bridge 实例（内存 port/token 回环），不读磁盘发现文件
    registerTools(server, createBridgeRequester(this._connection));
    return server;
  }

  /**
   * 处理 /mcp 请求（鉴权已完成）。POST/GET/DELETE 全部交给 transport。
   */
  async handleRequest(req: IncomingMessage, res: ServerResponse, parsedBody?: unknown): Promise<void> {
    if (this._disposed) {
      res.writeHead(503, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32000, message: 'Server shutting down' } }));
      return;
    }
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    const server = this._createServer();
    res.on('close', () => {
      void transport.close();
      void server.close();
    });
    await server.connect(transport);
    await transport.handleRequest(req, res, parsedBody);
  }

  dispose(): void {
    this._disposed = true;
  }
}

/** 读取请求体为 JSON（/mcp 的 JSON-RPC 内容），失败返回 undefined 让 transport 自行处理。
 * 超过 maxBytes 时销毁连接并抛错（与 REST 路由 MAX_BODY_SIZE 行为一致）。 */
export async function readJsonBody(
  req: IncomingMessage,
  maxBytes = 1024 * 1024,
): Promise<unknown | undefined> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    req.on('data', (chunk: Buffer) => {
      chunks.push(chunk);
      total += chunk.length;
      if (total > maxBytes) {
        req.destroy();
        reject(new Error('Request body too large'));
      }
    });
    req.on('end', () => {
      if (chunks.length === 0) { resolve(undefined); return; }
      const raw = Buffer.concat(chunks).toString('utf8');
      try {
        resolve(JSON.parse(raw));
      } catch {
        resolve(undefined);
      }
    });
    req.on('error', () => resolve(undefined));
  });
}
