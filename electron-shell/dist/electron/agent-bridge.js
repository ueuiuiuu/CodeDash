/**
 * Agent Bridge — 管理 agent-core 子进程，JSON-RPC over stdio
 *
 * 每一行是一个完整的 JSON-RPC 请求/响应/通知对象。
 * 支持双向 JSON-RPC：主进程 → agent-core 和 agent-core → 主进程。
 */
import { spawn, execSync } from "node:child_process";
import path from "node:path";
import { EventEmitter } from "node:events";
import os from "node:os";
export class AgentBridge extends EventEmitter {
    #proc = null;
    #pid = null;
    #pending = new Map();
    #nextId = 1;
    #bufferedLine = "";
    #hostHandlers = new Map();
    constructor(agentEntry) {
        super();
        // 使用 shell: true，Windows 上通过 cmd.exe 包装执行 npx
        this.#proc = spawn("npx", ["tsx", agentEntry], {
            cwd: path.join(agentEntry, "..", ".."),
            stdio: ["pipe", "pipe", "pipe"],
            shell: true,
        });
        this.#pid = this.#proc.pid ?? null;
        this.#proc.stdout?.on("data", (chunk) => {
            this.#handleStdout(chunk.toString());
        });
        this.#proc.stderr?.on("data", (chunk) => {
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
    request(method, params) {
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
    onHostRequest(method, handler) {
        this.#hostHandlers.set(method, handler);
    }
    /** 停止 agent-core */
    stop() {
        const pid = this.#pid;
        if (!pid)
            return;
        try {
            if (os.platform() === "win32") {
                execSync(`taskkill /PID ${pid} /T /F`, { stdio: "ignore" });
            }
            else {
                process.kill(-pid, "SIGTERM");
            }
        }
        catch {
            // 进程可能已退出，忽略
        }
        this.#proc = null;
        this.#pid = null;
    }
    // --- private ---
    #handleStdout(data) {
        this.#bufferedLine += data;
        const lines = this.#bufferedLine.split("\n");
        this.#bufferedLine = lines.pop() ?? "";
        for (const line of lines) {
            if (!line.trim())
                continue;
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
            }
            catch {
                // 非 JSON 输出，忽略
            }
        }
    }
    async #handleAgentRequest(req) {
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
        }
        catch (err) {
            this.#proc?.stdin?.write(JSON.stringify({
                jsonrpc: "2.0",
                error: { code: -32603, message: err.message ?? String(err) },
                id: req.id,
            }) + "\n");
        }
    }
}
