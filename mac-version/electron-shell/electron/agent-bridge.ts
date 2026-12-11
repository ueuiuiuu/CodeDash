/**
 * Agent Bridge — 管理 agent-core 子进程，JSON-RPC over stdio
 *
 * 每一行是一个完整的 JSON-RPC 请求/响应/通知对象。
 * 支持双向 JSON-RPC：主进程 → agent-core 和 agent-core → 主进程。
 */

import { spawn, ChildProcess, execSync } from "node:child_process";
import path from "node:path";
import { EventEmitter } from "node:events";
import os from "node:os";

type PendingRequest = {
  resolve: (value: unknown) => void;
  reject: (reason: Error) => void;
};

type HostRequestHandler = (params: unknown) => Promise<unknown>;

export class AgentBridge extends EventEmitter {
  #proc: ChildProcess | null = null;
  #pid: number | null = null;
  #pending = new Map<string | number, PendingRequest>();
  #nextId = 1;
  #bufferedLine = "";
  #hostHandlers = new Map<string, HostRequestHandler>();

  constructor(agentEntry: string) {
    super();

    // 生产模式：使用编译后的 JS；开发模式：使用 tsx
    //
    // 打包后不能依赖用户机器上的 `node`——改为用 Electron 自带二进制以 Node 模式运行
    // （ELECTRON_RUN_AS_NODE=1）。detached 让子进程自成进程组，便于 stop() 整组回收。
    const isPackaged = !agentEntry.includes("src") && agentEntry.endsWith(".js");
    if (isPackaged) {
      this.#proc = spawn(process.execPath, [agentEntry], {
        cwd: path.dirname(agentEntry),
        stdio: ["pipe", "pipe", "pipe"],
        detached: true,
        env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
      });
    } else {
      this.#proc = spawn("npx", ["tsx", agentEntry], {
        cwd: path.join(agentEntry, "..", ".."),
        stdio: ["pipe", "pipe", "pipe"],
        shell: true,
      });
    }
    this.#pid = this.#proc.pid ?? null;

    this.#proc.stdout?.on("data", (chunk: Buffer) => {
      this.#handleStdout(chunk.toString());
    });

    this.#proc.stderr?.on("data", (chunk: Buffer) => {
      process.stderr.write(`[agent-core] ${chunk}`);
    });

    this.#proc.on("close", (code) => {
      process.stderr.write(`[agent-core] exited with code ${code}\n`);
      this.#proc = null;
      this.#pid = null;
    });

    this.#proc.on("error", (err) => {
      process.stderr.write(`[agent-core] spawn error: ${err.message}\n`);
    });
  }

  /** 发送 JSON-RPC 请求到 agent-core，返回 Promise */
  request(method: string, params?: unknown): Promise<unknown> {
    return new Promise((resolve, reject) => {
      const id = this.#nextId++;
      const req = JSON.stringify({
        jsonrpc: "2.0",
        method,
        params,
        id,
      });
      this.#proc?.stdin?.write(req + "\n");

      this.#pending.set(id, { resolve, reject });

      // agent/chat 可能耗时很长（LLM + 多轮工具调用），给 30 分钟
      const timeoutMs = method === "agent/chat" ? 1_800_000 : 300_000;
      setTimeout(() => {
        if (this.#pending.has(id)) {
          this.#pending.delete(id);
          reject(new Error(`Request timeout: ${method}`));
        }
      }, timeoutMs);
    });
  }

  /** 注册 agent-core → 主进程的请求处理器 */
  onHostRequest(method: string, handler: HostRequestHandler): void {
    this.#hostHandlers.set(method, handler);
  }

  /** 停止 agent-core */
  stop(): void {
    const pid = this.#pid;
    const proc = this.#proc;
    if (!pid) return;
    try {
      if (os.platform() === "win32") {
        execSync(`taskkill /PID ${pid} /T /F`, { stdio: "ignore" });
      } else {
        // detached 起进程组后按组回收；失败则退回单进程 kill
        try {
          process.kill(-pid, "SIGTERM");
        } catch {
          proc?.kill("SIGTERM");
        }
      }
    } catch {
      // 进程可能已退出，忽略
    }
    this.#proc = null;
    this.#pid = null;
  }

  // --- private ---

  #handleStdout(data: string): void {
    this.#bufferedLine += data;
    const lines = this.#bufferedLine.split("\n");
    this.#bufferedLine = lines.pop() ?? "";

    for (const line of lines) {
      if (!line.trim()) continue;
      try {
        const msg = JSON.parse(line);

        // agent-core → 主进程的请求 (有 id 和 method，无 result/error)
        if ("id" in msg && msg.id !== null && "method" in msg && !("result" in msg) && !("error" in msg)) {
          this.#handleAgentRequest(msg);
          continue;
        }

        // agent-core → 主进程的响应 (有 id 和 result)
        if ("id" in msg && msg.id !== null && "result" in msg) {
          const pending = this.#pending.get(msg.id);
          if (pending) {
            this.#pending.delete(msg.id);
            pending.resolve(msg.result);
          }
          continue;
        }

        // agent-core → 主进程的错误响应 (有 id 和 error)
        if ("id" in msg && msg.id !== null && "error" in msg) {
          const pending = this.#pending.get(msg.id);
          if (pending) {
            this.#pending.delete(msg.id);
            pending.reject(new Error(msg.error.message));
          }
          continue;
        }

        // agent-core → 主进程的通知 (无 id，有 method)
        if ("method" in msg) {
          this.emit("notification", msg.method, msg.params);
        }
      } catch {
        // 非 JSON 输出，忽略
      }
    }
  }

  async #handleAgentRequest(req: any): Promise<void> {
    const handler = this.#hostHandlers.get(req.method);
    if (!handler) {
      this.#proc?.stdin?.write(JSON.stringify({
        jsonrpc: "2.0",
        error: { code: -32601, message: `Host method not found: ${req.method}` },
        id: req.id,
      }) + "\n");
      return;
    }

    try {
      const result = await handler(req.params);
      this.#proc?.stdin?.write(JSON.stringify({
        jsonrpc: "2.0",
        result,
        id: req.id,
      }) + "\n");
    } catch (err: any) {
      this.#proc?.stdin?.write(JSON.stringify({
        jsonrpc: "2.0",
        error: { code: -32603, message: err.message ?? String(err) },
        id: req.id,
      }) + "\n");
    }
  }
}
