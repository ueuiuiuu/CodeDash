/**
 * JSON-RPC 2.0 over stdio
 *
 * 支持双向通信：主进程 → agent-core 和 agent-core → 主进程。
 * 每行一个完整的 JSON-RPC 请求/响应/通知对象。
 */

import * as readline from "node:readline";
import type { JsonRpcRequest, JsonRpcResponse, JsonRpcNotification } from "../types.js";

type RequestHandler = (params: unknown) => Promise<unknown>;
type NotificationHandler = (params: unknown) => void;

type PendingHostRequest = {
  resolve: (value: unknown) => void;
  reject: (reason: Error) => void;
};

export class JsonRpcServer {
  #requestHandlers = new Map<string, RequestHandler>();
  #notificationHandlers = new Map<string, NotificationHandler>();
  #pendingHostRequests = new Map<string | number, PendingHostRequest>();
  #nextHostId = 100000; // 用大数字避免和主进程的 id 冲突
  #rl: ReturnType<typeof readline.createInterface>;

  constructor() {
    this.#rl = readline.createInterface({
      input: process.stdin,
      output: process.stdout,
      terminal: false,
    });
  }

  /** 注册请求处理方法 (有 id, 需返回 result) */
  on(method: string, handler: RequestHandler): this {
    this.#requestHandlers.set(method, handler);
    return this;
  }

  /** 注册通知处理方法 (无 id, 不回复) */
  onNotify(method: string, handler: NotificationHandler): this {
    this.#notificationHandlers.set(method, handler);
    return this;
  }

  /** 从 agent-core 向主进程发送通知 (无 id)。失败静默丢弃。 */
  notify(method: string, params?: unknown): void {
    const notification: JsonRpcNotification = {
      jsonrpc: "2.0",
      method,
      params,
    };
    try {
      process.stdout.write(JSON.stringify(notification) + "\n");
    } catch {
      // 管道已断（主进程退出等），静默丢弃
    }
  }

  /** agent-core 向主进程发送请求，返回 Promise。写入失败立即 reject。 */
  sendRequest(method: string, params?: unknown): Promise<unknown> {
    return new Promise((resolve, reject) => {
      const id = this.#nextHostId++;
      const req: JsonRpcRequest = {
        jsonrpc: "2.0",
        method,
        params,
        id,
      };
      try {
        process.stdout.write(JSON.stringify(req) + "\n");
      } catch (err) {
        reject(new Error(`Host request write failed: ${err instanceof Error ? err.message : String(err)}`));
        return;
      }

      this.#pendingHostRequests.set(id, { resolve, reject });
      setTimeout(() => {
        if (this.#pendingHostRequests.has(id)) {
          this.#pendingHostRequests.delete(id);
          reject(new Error(`Host request timeout: ${method}`));
        }
      }, method === "ui/ask" ? 900_000 : 180_000); // ui/ask 要等用户作答，放宽到 15 分钟；其余 3 分钟
    });
  }

  /** 启动监听 */
  start(): void {
    // 通知主进程已就绪
    this.notify("agent/ready", { version: "0.2.0" });

    this.#rl.on("line", (line: string) => {
      const trimmed = line.trim();
      if (!trimmed) return;

      let msg: any;
      try {
        msg = JSON.parse(trimmed);
      } catch {
        this.#sendError(null, -32700, "Parse error");
        return;
      }

      if (msg.jsonrpc !== "2.0") {
        this.#sendError(msg.id ?? null, -32600, "Invalid Request: jsonrpc must be 2.0");
        return;
      }

      // 响应到 agent-core 发出的请求 (有 id、result 或 error)
      if (msg.id !== undefined && msg.id !== null && (msg.result !== undefined || msg.error !== undefined)) {
        const pending = this.#pendingHostRequests.get(msg.id);
        if (pending) {
          this.#pendingHostRequests.delete(msg.id);
          if (msg.error) {
            pending.reject(new Error(msg.error.message ?? "Host error"));
          } else {
            pending.resolve(msg.result);
          }
        }
        return;
      }

      // 通知 (无 id) — 不回复
      if (msg.id === undefined || msg.id === null) {
        this.#handleNotification(msg as JsonRpcNotification);
        return;
      }

      // 请求 (有 id) — 异步处理并回复
      this.#handleRequest(msg as JsonRpcRequest);
    });

    process.stderr.write("[agent-core] JSON-RPC server started, waiting for requests...\n");
  }

  // --- private ---

  async #handleRequest(req: JsonRpcRequest): Promise<void> {
    const handler = this.#requestHandlers.get(req.method);
    if (!handler) {
      this.#sendError(req.id, -32601, `Method not found: ${req.method}`);
      return;
    }

    try {
      const result = await handler(req.params);
      this.#sendResult(req.id, result);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.#sendError(req.id, -32603, message);
    }
  }

  #handleNotification(notif: JsonRpcNotification): void {
    const handler = this.#notificationHandlers.get(notif.method);
    if (handler) {
      try {
        handler(notif.params);
      } catch (err) {
        process.stderr.write(`[agent-core] Notification handler error (${notif.method}): ${err}\n`);
      }
    }
  }

  #sendResult(id: string | number | null, result: unknown): void {
    const resp: JsonRpcResponse = { jsonrpc: "2.0", result, id };
    try { process.stdout.write(JSON.stringify(resp) + "\n"); } catch { /* 管道断开 */ }
  }

  #sendError(id: string | number | null, code: number, message: string): void {
    const resp: JsonRpcResponse = { jsonrpc: "2.0", error: { code, message }, id };
    try { process.stdout.write(JSON.stringify(resp) + "\n"); } catch { /* 管道断开 */ }
  }
}
