/**
 * MCP Client — 管理单个 MCP 插件子进程的生命周期和 JSON-RPC 通信
 */

import { spawn, ChildProcess } from "child_process";
import { createInterface } from "readline";
import type {
  McpServerConfig,
  McpTool,
  McpToolResult,
  McpJsonRpc,
} from "./types.js";

export class McpClient {
  private proc: ChildProcess | null = null;
  private rl: ReturnType<typeof createInterface> | null = null;
  private pending = new Map<number | string, { resolve: (v: any) => void; reject: (e: any) => void }>();
  private msgId = 0;
  private _tools: McpTool[] = [];
  private _serverInfo: any = null;
  private _closed = false;

  constructor(public config: McpServerConfig) {}

  get name(): string {
    return this.config.name;
  }

  get tools(): McpTool[] {
    return this._tools;
  }

  get running(): boolean {
    return this.proc !== null && !this._closed;
  }

  /** 子进程 pid（未运行时为 undefined），供测试确认进程确实退出了 */
  get pid(): number | undefined {
    return this.proc?.pid;
  }

  /** 启动 MCP 服务器进程 */
  async start(): Promise<void> {
    if (this.proc) return;

    this._closed = false;
    const env = { ...process.env, ...this.config.env };

    this.proc = spawn(this.config.command, this.config.args, {
      stdio: ["pipe", "pipe", "inherit"],
      env,
    });

    this.proc.on("exit", (code) => {
      this._closed = true;
      this.proc = null;
      // Reject all pending requests
      for (const [, p] of this.pending) p.reject(new Error(`MCP process exited with code ${code}`));
      this.pending.clear();
    });

    this.proc.on("error", (err) => {
      this._closed = true;
      for (const [, p] of this.pending) p.reject(err);
      this.pending.clear();
    });

    this.rl = createInterface({ input: this.proc.stdout! });
    this.rl.on("line", (line: string) => {
      try {
        const msg = JSON.parse(line);
        if (msg.id != null && this.pending.has(msg.id)) {
          const p = this.pending.get(msg.id)!;
          this.pending.delete(msg.id);
          if (msg.error) p.reject(new Error(msg.error.message || String(msg.error)));
          else p.resolve(msg.result);
        }
      } catch { /* ignore parse errors */ }
    });

    // 发送 initialize 请求
    const caps = await this.request("initialize", {
      protocolVersion: "2024-11-05",
      capabilities: {},
      clientInfo: { name: "udash-mcp", version: "1.0.0" },
    });
    this._serverInfo = caps;

    // MCP 2024-11-05 规范要求客户端在收到 initialize 响应后回发这条通知。
    // 宽松的实现不在意，严格的 server 会一直卡在初始化阶段。
    this.notify("notifications/initialized");
  }

  /** 发送 JSON-RPC 通知（无 id、不等待响应） */
  notify(method: string, params?: any): void {
    if (!this.proc || this._closed) return;
    const msg: McpJsonRpc = { jsonrpc: "2.0", method, params };
    try {
      this.proc.stdin!.write(JSON.stringify(msg) + "\n");
    } catch { /* 子进程已退出，忽略 */ }
  }

  /** 发送 JSON-RPC 请求 */
  async request(method: string, params?: any): Promise<any> {
    if (!this.proc || this._closed) throw new Error(`MCP plugin "${this.name}" not running`);

    const id = ++this.msgId;
    const msg: McpJsonRpc = { jsonrpc: "2.0", id, method, params };

    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`MCP request "${method}" timed out`));
      }, 30_000);

      this.pending.set(id, {
        resolve: (v) => { clearTimeout(timeout); resolve(v); },
        reject: (e) => { clearTimeout(timeout); reject(e); },
      });

      this.proc!.stdin!.write(JSON.stringify(msg) + "\n");
    });
  }

  /** 列举 MCP 服务器暴露的工具 */
  async listTools(): Promise<McpTool[]> {
    const result = await this.request("tools/list");
    this._tools = result?.tools ?? [];
    return this._tools;
  }

  /** 调用 MCP 工具 */
  async callTool(name: string, args: Record<string, unknown>): Promise<McpToolResult> {
    return this.request("tools/call", { name, arguments: args });
  }

  /** 关闭 MCP 服务器 */
  async stop(): Promise<void> {
    this._closed = true;
    if (this.rl) { this.rl.close(); this.rl = null; }
    if (this.proc) {
      this.proc.kill();
      this.proc = null;
    }
    this.pending.clear();
  }

  /**
   * 同步杀死子进程。
   *
   * 只用于 `process.on("exit")` —— 那里无法 await，异步的 stop() 跑不完，
   * 子进程会变成孤儿。
   */
  killSync(): void {
    this._closed = true;
    if (this.rl) {
      try { this.rl.close(); } catch { /* ignore */ }
      this.rl = null;
    }
    if (this.proc) {
      try { this.proc.kill(); } catch { /* 子进程可能已退出 */ }
      this.proc = null;
    }
    this.pending.clear();
  }
}
