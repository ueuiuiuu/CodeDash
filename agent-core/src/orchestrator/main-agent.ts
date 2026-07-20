/**
 * 主 Agent 循环
 *
 * 完整的 think → act → stream → index → done 闭环。
 *
 * 流程:
 *  1. 接收用户消息
 *  2. buildMessages (上下文构建 + 记忆召回)
 *  3. LLM stream (SSE → 通知 Qt)
 *  4. tool loop (执行工具 → 结果 → 继续 LLM)
 *  5. 完成 turn → 持久化 → 异步触发 IndexerAgent
 */

import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import type {
  Turn,
  Message,
  ToolCall,
  StreamEvent,
  RankedMemory,
  Task,
  Session,
  ToolResult,
  ContentPart,
  SubAgentTrace,
} from "../types.js";
import { contentToStr } from "../types.js";
import { config, isEmbeddingEnabled } from "../config.js";
import { SessionManager } from "../session/session.js";
import { SessionStore } from "../session/session-store.js";
import { LlmClient } from "../llm/client.js";
import { ToolRegistry } from "../tools/registry.js";
import { ToolExecutor } from "../tools/executor.js";
import { PermissionManager } from "../tools/permission.js";
import { ContextManager, type CompressionExecutor, type CompressionTask } from "../context/context-manager.js";
import { TaskLayer } from "../context/task-layer.js";
import { TurnLayer } from "../context/turn-layer.js";
import { IndexerAgent } from "./indexer-agent.js";
import { buildColdCondensePrompt, buildWarmCondensePrompt, buildFullCondensePrompt } from "../context/compressor.js";
import type { IndexNotify } from "./indexer-agent.js";
import { recall } from "./recall.js";
import { estimateTokens } from "../context/tokenizer.js";
import { parsePlanFile, getPlanPath, savePlanFile, readPlanFile, isPlanContent } from "../plan/plan-file.js";
import { buildPlanSystemPrompt } from "../plan/plan-prompt.js";
import { loadTodos, updateTodos, syncPlanToTodos } from "../plan/todo-manager.js";
import { createTodoWriteTool } from "../tools/builtins/todo-write.js";
import { codeSearchTool, setCodeIndexer } from "../tools/builtins/code-search.js";
import { CodeIndexer } from "../code-search/indexer.js";
import { isUdashSourceDir } from "../code-search/scanner.js";
import type { PlanFile, TodoItem } from "../plan/types.js";

// Plan 模式允许的只读工具集
const PLAN_READONLY_TOOLS = new Set(["ReadFile", "Grep", "Glob", "WebFetch", "expand_turn", "todo_write", "code_search"]);

// SubAgent 只读工具集（不含 todo_write、不含 subagent_explore 自身、不含写工具）
const SUBAGENT_READONLY_TOOLS = new Set([
  "ReadFile", "Grep", "Glob", "WebFetch",
  "code_search", "expand_turn",
  "browser_navigate", "browser_snapshot",
]);

/** 获取用户自定义的提示词覆盖值。返回 null 表示使用默认值 */
function getPromptOverride(key: string): string | null {
  const ov = config.promptOverrides[key];
  return ov?.customValue ?? null;
}

/** 对工具列表应用描述覆盖 */
function applyToolOverrides(tools: import("../types.js").ToolDef[]): import("../types.js").ToolDef[] {
  return tools.map((t) => {
    const overrideKey = `tool.${t.name}`;
    const desc = getPromptOverride(overrideKey);
    if (desc) {
      return { ...t, description: desc };
    }
    return t;
  });
}

// SubAgent 系统提示词
const SUBAGENT_SYSTEM_PROMPT = `You are a read-only code exploration sub-agent. Your job is to thoroughly investigate a codebase and return a STRUCTURED, SELF-CONTAINED conclusion to the parent agent.

CRITICAL RULES:
- You have ONLY read tools: ReadFile, Grep, Glob, WebFetch, code_search, expand_turn
- You CANNOT modify files, execute commands, or create sub-agents
- Your conclusion MUST be complete and self-contained. The parent agent CANNOT see your tool calls or trace. Never say "see trace above" or "findings above".
- If the task is too large for one exploration, clearly state what was covered and what was NOT covered.
- Prioritize: cover the most important/requested items first, then secondary items if time permits.

CONCLUSION FORMAT (required):
When you finish, output a single structured report:

## Summary
Brief 2-3 sentence overview of what was found.

## Files Found
- \`/absolute/path/to/file\` — brief description
- ...

## Architecture / Patterns
Key architectural patterns, data flows, module relationships discovered.

## Key Code Snippets
Relevant code excerpts with file paths and line numbers.

## Uncovered Areas (if any)
Any requested areas that were not explored, with brief reason.

EXPLORATION STRATEGY:
- Start broad: use Grep/Glob to map the landscape
- Then drill deep: use ReadFile on the most promising files
- Do NOT call tools just to collect more data — call them to ANSWER the question
- After 5-7 rounds of exploration, you should have enough data to write the conclusion`;

export type StreamSender = (event: StreamEvent) => void;

export type QueuedOperation = {
  id: string;
  message: string;
  sessionId?: string;
  workspaceRoot?: string;
  systemPrompt?: string;
  mode?: "agent" | "plan";
  allowedTools?: string[];
  resolve: (turn: Turn) => void;
  reject: (err: Error) => void;
  send: StreamSender;
};

// --- Recall 回退：检测用户是否在回溯早期对话 ---
const RECALL_INTENT_RE = /最早|最初|第一句|第一轮|开头|之前.*说|说过什么|回顾.*第.*问|最开始|以前|前面|开始.*时候|还记得.*吗|当时.*说|原话|之前.*讨论|之前.*聊|之前.*问/;

function isRecallIntent(message: string): boolean {
  return RECALL_INTENT_RE.test(message);
}

function buildFallbackRecall(turns: Turn[]): RankedMemory[] {
  if (turns.length === 0) return [];
  return [{
    score: 1,
    turns,
    snippet: turns
      .map((t) =>
        t.messages
          .filter((m) => m.role === "user")
          .map((m) => m.content)
          .join(" ")
      )
      .join("\n")
      .slice(0, 500),
  }];
}

/**
 * 将 ToolResult 转换为 Message.content。
 * 当工具结果包含 image（base64 截图）时，构建多模态 ContentPart[]；
 * 否则保持纯文本。
 */
function buildToolContent(result: ToolResult | undefined): string | ContentPart[] {
  const text = result?.output ?? `Error: ${result?.error ?? "unknown"}`;
  if (result?.image && result?.imageFormat) {
    return [
      { type: "text", text },
      {
        type: "image_url",
        image_url: {
          url: `data:image/${result.imageFormat};base64,${result.image}`,
          detail: "auto" as const,
        },
      },
    ];
  }
  return text;
}

export class MainAgent {
  #session: SessionManager;
  #store: SessionStore;
  #llm: LlmClient;
  #registry: ToolRegistry;
  #executor: ToolExecutor;
  #permission: PermissionManager;
  #ctx: ContextManager;
  #taskLayer: TaskLayer;
  #turnLayer: TurnLayer;
  #indexer: IndexerAgent;
  #codeIndexer: CodeIndexer | null = null;
  #codeIndexTimer: ReturnType<typeof setInterval> | null = null;
  #codeIndexWorkspace: string | null = null;

  #currentSender: StreamSender | null = null;

  #toolApproveQueue: Array<{
    approve: () => void;
    reject: () => void;
    toolName: string;
    args: string;
    toolId: string;
  }> = [];

  // 消息缓冲队列
  #active = false;
  #queue: QueuedOperation[] = [];
  #steerInput: string | null = null;
  #notificationSender: StreamSender | null = null;

  constructor() {
    this.#store = new SessionStore();

    this.#taskLayer = new TaskLayer();
    this.#turnLayer = new TurnLayer();
    this.#ctx = new ContextManager(this.#taskLayer);

    const session = this.#store.create();
    this.#session = new SessionManager(session);

    this.#llm = new LlmClient();
    this.#registry = new ToolRegistry();
    // 注册 expand_turn 工具 — LLM 可展开历史任务查看原文
    this.#registry.registerAll([{
      name: "expand_turn",
      description:
        "Expand a historical task to view its original conversation turns. " +
        "Call this when you need the exact content/words of a previously summarized task. " +
        "The taskId can be found in [历史任务摘要 #taskId] annotations.",
      parameters: {
        type: "object",
        properties: {
          taskId: { type: "string", description: "The task ID to expand (e.g. from [历史任务摘要 #xxx])" },
        },
        required: ["taskId"],
      },
      requiresApproval: false,
      execute: async (args) => {
        const { taskId } = args as { taskId: string };
        const task = this.#taskLayer.getTask(taskId);
        if (!task) return { success: false, output: "", error: `Task not found: ${taskId}` };
        const turns = this.#session.session.turns.filter((t) => t.taskId === taskId);
        if (turns.length === 0) return { success: false, output: "", error: `No turns found for task: ${taskId}` };
        const text = turns
          .map((t) => {
            const userMsgs = t.messages.filter((m) => m.role === "user").map((m) => m.content).join("\n");
            const asstMsgs = t.messages.filter((m) => m.role === "assistant").map((m) => m.content).join("\n");
            return `--- Turn ---\nUser: ${userMsgs}\nAssistant: ${asstMsgs}`;
          })
          .join("\n\n");
        return { success: true, output: `Task "${task.summary}" (turns ${task.turnRange.start}-${task.turnRange.end}):\n\n${text}` };
      },
    },
    // 注册 todo_write 工具 — 管理全局待办列表
    createTodoWriteTool(() => this.#session.session.id),
    ]);
    this.#permission = new PermissionManager(config.tools.permissionMode);

    this.#executor = new ToolExecutor(
      this.#registry,
      (pending) => {
        const wasEmpty = this.#toolApproveQueue.length === 0;
        this.#toolApproveQueue.push({
          approve: () => pending.resolve(true),
          reject: () => pending.resolve(false),
          toolName: pending.tool.name,
          args: pending.call.function.arguments,
          toolId: pending.call.id,
        });
        // 首个待审批工具：通知前端
        if (wasEmpty && this.#currentSender) {
          this.#currentSender({
            type: "approval_needed",
            toolName: pending.tool.name,
            toolId: pending.call.id,
            arguments: pending.call.function.arguments,
          });
        }
      },
    );

    this.#indexer = new IndexerAgent(
      session.id,
      this.#taskLayer,
      this.#turnLayer,
      this.#llm,
      (status) => { this.#notificationSender?.({ type: "indexing_status", phase: status.phase }); },
    );
  }

  /** 注册工具 */
  registerTools(tools: import("../types.js").ToolDef[]): void {
    this.#registry.registerAll(tools);
  }

  /** 
   * 初始化 CodeSearch 索引 (后台异步)。
   * 幂等: 多次调用不会重复初始化。
   * 工具始终注册 (LLM 可看到)，索引仅在 embedding 可用时构建。
   */
  async initCodeIndexer(workspaceRoot: string): Promise<void> {
    // 工具始终注册 (如果尚未注册)
    try {
      this.#registry.registerAll([codeSearchTool]);
    } catch {
      // 已注册则跳过
    }

    if (!config.codeSearch.enabled) {
      this.shutdownCodeIndexer();
      return;
    }
    if (!isEmbeddingEnabled()) {
      this.shutdownCodeIndexer();
      return;
    }

    // 避免索引 UDash 自身源码
    if (isUdashSourceDir(workspaceRoot)) {
      process.stderr.write(`[code-indexer] skipping UDash source dir: ${workspaceRoot}\n`);
      return;
    }

    // workspace 变更 → 重建索引器
    if (this.#codeIndexer && this.#codeIndexWorkspace !== workspaceRoot) {
      process.stderr.write(`[code-indexer] workspace changed, recreating indexer\n`);
      this.shutdownCodeIndexer();
    }

    // 已初始化且 workspace 未变 → 增量更新
    if (this.#codeIndexer) {
      if (this.#codeIndexer.ready) {
        // 索引已就绪，推送完成状态给前端（解决切项目时顶栏不更新）
        this.#notificationSender?.({ type: "code_indexing_status" as any, phase: "done", percent: 100, model: undefined } as any);
        this.#codeIndexer.incrementalUpdate().catch((err) => {
          process.stderr.write(`[code-indexer] incremental update failed: ${err}\n`);
        });
      } else {
        this.#codeIndexer.buildIndex().catch((err) => {
          process.stderr.write(`[code-indexer] build failed: ${err}\n`);
        });
      }
      return;
    }

    // 读取项目类型
    let projectType: "standard" | "info" | "clean" = "standard";
    try {
      const configPath = path.join(workspaceRoot, ".udash", "project.json");
      if (fs.existsSync(configPath)) {
        const raw = fs.readFileSync(configPath, "utf-8");
        const config = JSON.parse(raw);
        if (config.type) projectType = config.type;
      }
    } catch {}

    this.#codeIndexer = new CodeIndexer(workspaceRoot, projectType);
    this.#codeIndexWorkspace = workspaceRoot;
    setCodeIndexer(this.#codeIndexer);

    // 索引进度通知 → 前端
    this.#codeIndexer.setProgressCallback((p) => {
      this.#notificationSender?.({
        type: "code_indexing_status" as any,
        phase: p.phase,
        percent: p.percent,
        currentFile: p.currentFile,
        model: p.model,
      } as any);
    });

    // 后台构建索引
    const indexer = this.#codeIndexer;
    indexer.buildIndex().then((result) => {
      if (!result.ok && result.error) {
        process.stderr.write(`[code-indexer] build failed: ${result.error}\n`);
        this.#notificationSender?.({ type: "code_indexing_status" as any, phase: "error", percent: 100 } as any);
      } else {
        process.stderr.write(`[code-indexer] build complete (${indexer.ready ? "ready" : "empty"})\n`);
        this.#notificationSender?.({ type: "code_indexing_status" as any, phase: "done", percent: 100, model: undefined } as any);
      }
    });

    // 定时增量更新 (5 分钟)
    this.#codeIndexTimer = setInterval(() => {
      if (this.#codeIndexer && config.codeSearch.enabled) {
        this.#codeIndexer.incrementalUpdate().catch((err) => {
          process.stderr.write(`[code-indexer] incremental update failed: ${err}\n`);
        });
      }
    }, 5 * 60 * 1000);
  }

  /** 关闭 CodeSearch 索引器 */
  shutdownCodeIndexer(): void {
    if (this.#codeIndexTimer) {
      clearInterval(this.#codeIndexTimer);
      this.#codeIndexTimer = null;
    }
    this.#codeIndexer = null;
    this.#codeIndexWorkspace = null;
    setCodeIndexer(null);
  }

  /** 当前索引器绑定的 workspace */
  get codeIndexWorkspace(): string | null {
    return this.#codeIndexWorkspace;
  }

  /** 是否正在构建索引 */
  get codeIndexBuilding(): boolean {
    return (this.#codeIndexer as any)?._isBuilding === true;
  }

  /** 当前索引器的向量数量 */
  get codeIndexChunkCount(): number {
    return this.#codeIndexer?.ready ? (this.#codeIndexer as any)?._store?.size ?? 0 : 0;
  }

  /** 强制重建 CodeSearch 索引（fire-and-forget，进度通过 code_indexing_status 事件推送） */
  rebuildCodeIndex(): void {
    if (!this.#codeIndexer) return;
    this.#codeIndexer.buildIndex().catch((err) => {
      process.stderr.write(`[code-indexer] rebuild failed: ${err}\n`);
    });
  }

  /** 增量更新 CodeSearch 索引（fire-and-forget） */
  updateCodeIndex(): void {
    if (!this.#codeIndexer) return;
    this.#codeIndexer.incrementalUpdate().catch((err) => {
      process.stderr.write(`[code-indexer] incremental update failed: ${err}\n`);
    });
  }

  /** 处理待批准的工具 (Qt 调用 tool/approve 或 tool/reject 时) */
  get pendingApprovals(): Array<{ approve: () => void; reject: () => void; toolName: string; args: string; toolId: string }> {
    return this.#toolApproveQueue;
  }

  // ==========================================================
  // 消息缓冲与 steer
  // ==========================================================

  /** 是否正在处理 turn */
  get isActive(): boolean {
    return this.#active;
  }

  /** 获取当前排队中的 op */
  getQueuedMessages(): Array<{ id: string; message: string }> {
    return this.#queue.map((q) => ({ id: q.id, message: q.message }));
  }

  /**
   * 向当前正在运行的 turn 注入额外输入 (steer)。
   * 在下一轮 tool loop 迭代时作为 user message 追加。
   */
  steer(input: string): void {
    this.#steerInput = input;
  }

  /** 取消队列中指定 id 的 op（仅限尚未执行的） */
  cancelQueuedMessage(id: string): boolean {
    const idx = this.#queue.findIndex((op) => op.id === id);
    if (idx < 0) return false;
    const [op] = this.#queue.splice(idx, 1);
    op.resolve(null as unknown as Turn);
    return true;
  }

  /** 设置通知发送器，用于在无活跃 turn 时也能推送队列状态和索引状态到前端 */
  setNotificationSender(sender: StreamSender): void {
    this.#notificationSender = sender;
    this.#indexer.setNotify((status) => sender({ type: "indexing_status", phase: status.phase }));
  }

  /**
   * 带队列语义的 chat 入口。
   * 若当前无活跃 turn 则立即执行；否则将 op 入队，保持请求挂起直到处理完成。
   */
  chat(
    message: string,
    send: StreamSender,
    sessionId?: string,
    workspaceRoot?: string,
    systemPrompt?: string,
    mode?: "agent" | "plan",
    allowedTools?: string[],
  ): Promise<Turn> {
    return new Promise<Turn>((resolve, reject) => {
      const op: QueuedOperation = {
        id: randomUUID(),
        message,
        sessionId,
        workspaceRoot,
        systemPrompt,
        mode,
        allowedTools,
        resolve,
        reject,
        send,
      };
      this.#queue.push(op);

      // 通知前端队列状态变化
      this.#notifyQueueChange();

      if (!this.#active) {
        this.#processQueue().catch(() => {});
      }
    });
  }

  /** 中止当前活跃 turn 并清空队列 */
  abortCurrentTurn(): void {
    this.#llm.abort();
    // 清空 steer
    this.#steerInput = null;
    // 清空队列（reject 所有等待）
    for (const op of this.#queue) {
      op.reject(new Error("cancelled"));
    }
    this.#queue = [];
    this.#notifyQueueChange();
  }

  /** 通知前端队列状态变化 */
  #notifyQueueChange(): void {
    const sender = this.#currentSender ?? this.#notificationSender;
    if (sender) {
      sender({
        type: "queue_status",
        items: this.#queue.map((q) => ({ id: q.id, message: q.message })),
        active: this.#active,
      });
    }
  }

  /** 消费队列：逐项取出并执行 runTurn，直到队列为空 */
  async #processQueue(): Promise<void> {
    this.#active = true;
    while (this.#queue.length > 0) {
      const op = this.#queue.shift()!;
      this.#notifyQueueChange();

      try {
        if (op.sessionId && op.sessionId !== this.#session.session.id) {
          await this.switchSession(op.sessionId);
        }
        const turn = await this.runTurn(
          op.message,
          op.send,
          op.workspaceRoot,
          op.systemPrompt,
          op.sessionId,
          op.mode,
          op.allowedTools,
        );
        op.resolve(turn);
      } catch (e) {
        op.reject(e instanceof Error ? e : new Error(String(e)));
      }
    }
    this.#active = false;
    this.#notifyQueueChange();
  }

  // ==========================================================
  // 会话管理
  // ==========================================================

  /** 创建新会话并切换到它 */
  createNewSession(workspaceRoot?: string, compressionMode?: "async" | "sync"): Session {
    this.#clearQueue();
    const mode = compressionMode ?? "async";
    const session = this.#store.create(workspaceRoot, mode);
    this.#session = new SessionManager(session);
    // 新会话：清空并重建索引
    this.#clearIndexes();
    this.#rebuildIndexes(session);
    this.#ctx.setCompressionMode(mode);
    this.#setupCompressionExecutor();
    this.#indexer = new IndexerAgent(
      session.id,
      this.#taskLayer,
      this.#turnLayer,
      this.#llm,
      (status) => { this.#notificationSender?.({ type: "indexing_status", phase: status.phase }); },
    );
    return session;
  }

  /** 切换到指定会话 */
  async switchSession(sessionId: string): Promise<boolean> {
    const session = this.#store.load(sessionId);
    if (!session) return false;
    this.#clearQueue();
    this.#session = new SessionManager(session);
    this.#ctx.setCompressionMode(session.compressionMode ?? "async");
    // 清空并尝试从磁盘恢复索引，失败则重建
    this.#clearIndexes();
    const loaded = this.#store.loadIndexes(sessionId);
    if (loaded) {
      this.#taskLayer.loadFrom(loaded.taskLayerData);
      this.#turnLayer.loadFrom(loaded.turnLayerData);
    } else {
      this.#rebuildIndexes(session);
    }
    this.#indexer = new IndexerAgent(
      session.id,
      this.#taskLayer,
      this.#turnLayer,
      this.#llm,
      (status) => { this.#notificationSender?.({ type: "indexing_status", phase: status.phase }); },
    );
    return true;
  }

  /** 清空当前两层索引 (在切换会话前调用) */
  #clearIndexes(): void {
    // 新建空白层替换旧层 — ContextManager 持有引用需同步更新
    this.#taskLayer = new TaskLayer();
    this.#turnLayer = new TurnLayer();
    this.#ctx = new ContextManager(this.#taskLayer);
  }

  /** 将 LLM 客户端注入 ContextManager 的压缩执行器 */
  #setupCompressionExecutor(): void {
    const executor: CompressionExecutor = {
      compressCold: async (tasks, ratio) => {
        const result = new Map<string, string>();
        for (const task of tasks) {
          try {
            const prompt = buildColdCondensePrompt(task, ratio);
            const resp = await this.#llm.chat([{ role: "user", content: prompt }]);
            const text = contentToStr(resp.content ?? "");
            // 尝试解析 JSON 或直接使用文本
            try {
              const parsed = JSON.parse(text);
              result.set(task.taskId, parsed.summary || text.slice(0, 200));
            } catch {
              result.set(task.taskId, text.slice(0, 200));
            }
          } catch {
            // 压缩失败，保留原始摘要的截断版
            result.set(task.taskId, task.summary.slice(0, Math.floor(task.summary.length * ratio)));
          }
        }
        return result;
      },
      compressWarm: async (tasks, ratio) => {
        const result = new Map<string, string>();
        for (const task of tasks) {
          try {
            const prompt = buildWarmCondensePrompt(task, ratio);
            const resp = await this.#llm.chat([{ role: "user", content: prompt }]);
            result.set(task.taskId, (contentToStr(resp.content) || task.summary).slice(0, 300));
          } catch {
            result.set(task.taskId, task.summary.slice(0, Math.floor(task.summary.length * ratio)));
          }
        }
        return result;
      },
      compressFull: async (turns, ratio, preserveLast) => {
        try {
          const prompt = buildFullCondensePrompt(turns, ratio, preserveLast);
          const resp = await this.#llm.chat([{ role: "user", content: prompt }]);
          return contentToStr(resp.content ?? "");
        } catch {
          return "";
        }
      },
    };
    this.#ctx.setCompressionExecutor(executor);
  }

  /** 从 Session 数据重建两层索引。不恢复 turn embedding（仅存在于 index cache 中），重建后 BM25 可用但向量召回需等待 indexer 重新生成。 */
  #rebuildIndexes(session: Session): void {
    for (const task of session.tasks) {
      if (task.embedding) {
        // Float32Array → 来自内存（新建未持久化）
        // Array → JSON 反序列化后的普通数组
        // 普通对象 → JSON 反序列化 Float32Array 的结果
        const emb =
          task.embedding instanceof Float32Array
            ? task.embedding
            : Array.isArray(task.embedding)
              ? new Float32Array(task.embedding)
              : new Float32Array(Object.values(task.embedding as Record<string, number>));
        if (emb.length > 0) {
          this.#taskLayer.setEmbedding(task.taskId, emb);
        }
      }
      this.#taskLayer.addTask(task);
    }
    for (const turn of session.turns) {
      this.#turnLayer.addTurn(turn);
    }
  }

  /** 清空队列（会话切换用，静默 reject 所有等待） */
  #clearQueue(): void {
    for (const op of this.#queue) {
      op.reject(new Error("session changed"));
    }
    this.#queue = [];
  }

  /** 列出所有会话摘要 */
  listSessions(): Array<{ id: string; state: string; workspaceRoot?: string; title?: string; compressionMode?: string; createdAt: number }> {
    const ids = this.#store.listIds();
    return ids
      .map((id) => {
        const s = this.#store.load(id);
        return s
          ? { id: s.id, state: s.state, workspaceRoot: s.workspaceRoot, title: s.title, compressionMode: s.compressionMode, createdAt: s.createdAt }
          : null;
      })
      .filter(Boolean) as Array<{ id: string; state: string; workspaceRoot?: string; title?: string; compressionMode?: string; createdAt: number }>;
  }

  /** 删除会话 */
  deleteSession(sessionId: string): boolean {
    return this.#store.delete(sessionId);
  }

  /** 使用 LLM 为会话生成标题，失败时回退到首条用户消息截断 */
  async generateSessionTitle(sessionId: string): Promise<string> {
    const session = this.#store.load(sessionId);
    if (!session) throw new Error("Session not found");

    // 单次遍历：同时收集首条用户消息和对话摘要
    let firstUserContent = "";
    const dialogParts: string[] = [];
    for (const turn of session.turns) {
      for (const m of turn.messages) {
        if (m.role === "user" || m.role === "assistant") {
          dialogParts.push(`${m.role}: ${contentToStr(m.content).slice(0, 300)}`);
          if (!firstUserContent && m.role === "user") {
            firstUserContent = contentToStr(m.content);
          }
        }
      }
    }
    const dialog = dialogParts.join("\n");
    const fallback = (firstUserContent || "Untitled").slice(0, 50);

    // 尝试 LLM 生成
    if (this.#llm) {
      try {
        const prompt =
          "Summarize the following conversation into one short title (max 10 words, in the same language as the user). Return ONLY the title, no quotes, no explanation.\n\n" +
          dialog.slice(0, 4000);
        const resp = await this.#llm.chat([{ role: "user", content: prompt }]);
        const title = contentToStr(resp.content).trim().slice(0, 80);
        if (title) {
          session.title = title;
          this.#store.save(session);
          return title;
        }
      } catch {
        // LLM 失败，用 fallback
      }
    }

    // 保存 fallback
    if (!session.title) {
      session.title = fallback;
      this.#store.save(session);
    }
    return session.title ?? fallback;
  }

  /** 直接设置会话标题（不调用 LLM） */
  setSessionTitle(sessionId: string, title: string): void {
    const session = this.#store.load(sessionId);
    if (!session) return;
    session.title = title;
    this.#store.save(session);
  }

  /** 获取会话历史消息 */
  getSessionHistory(sessionId: string): any[] {
    const session = this.#store.load(sessionId);
    if (!session) return [];
    return session.turns.flatMap((turn) =>
      turn.messages
        .filter((m) => m.role === "user" || m.role === "assistant")
        .map((m) => ({
          role: m.role,
          content: m.content,
          tool_calls: m.tool_calls ?? null,
          timestamp: turn.timestamp,
        }))
    );
  }

  /** Fork 会话：复制截止到指定 turn 的历史到新会话 */
  forkSession(sessionId: string, cutoffTurnIndex: number): Session | null {
    const source = this.#store.load(sessionId);
    if (!source) return null;
    if (cutoffTurnIndex < 0 || cutoffTurnIndex >= source.turns.length) return null;
    return this.#doFork(source, cutoffTurnIndex);
  }

  /** Copy 会话：复制全部 turns 到新会话 */
  copySession(sessionId: string): Session | null {
    const source = this.#store.load(sessionId);
    if (!source) return null;
    return this.#doFork(source, source.turns.length - 1);
  }

  /** 内部 Fork/Copy 实现 */
  #doFork(source: Session, cutoffTurnIndex: number): Session | null {

    // 创建新会话，继承 workspaceRoot 和 compressionMode
    const newSession = this.#store.create(source.workspaceRoot, source.compressionMode);
    if (!newSession) return null;

    // Fork 命名：始终用根标题（剥离已有 Fork 前缀），确保同一源会话的 Fork 序号递增
    const rootTitle = (source.title || "Untitled").replace(/^Fork\(\d+\)\s+/, "");
    let maxN = 0;
    const escaped = rootTitle.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const pattern = new RegExp(`^Fork\\((\\d+)\\)\\s${escaped}$`);
    for (const id of this.#store.listIds()) {
      const s = this.#store.load(id);
      if (s?.title) {
        const m = s.title.match(pattern);
        if (m) maxN = Math.max(maxN, parseInt(m[1], 10));
      }
    }
    newSession.title = `Fork(${maxN + 1}) ${rootTitle}`;
    newSession.updatedAt = Date.now();

    // 复制截止到 cutoffTurnIndex 的 turns（深拷贝，避免引用污染）
    const clonedTurns = source.turns.slice(0, cutoffTurnIndex + 1).map((turn) => ({
      ...turn,
      messages: turn.messages.map((m) => ({ ...m })),
    }));
    newSession.turns = clonedTurns;
    // 仅复制与该 turn 范围相关的 tasks（taskId 匹配 turn 中的 tool call）
    const relevantTaskIds = new Set<string>();
    for (const turn of clonedTurns) {
      for (const msg of turn.messages) {
        if (msg.tool_calls) {
          for (const tc of msg.tool_calls) {
            if (tc.taskId) relevantTaskIds.add(tc.taskId);
          }
        }
      }
    }
    newSession.tasks = (source.tasks ?? []).filter((t) => relevantTaskIds.has(t.taskId));
    this.#store.save(newSession);

    // 为新会话构建并持久化索引（使用临时层，不污染当前 agent 的内存状态）
    const tmpTaskLayer = new TaskLayer();
    const tmpTurnLayer = new TurnLayer();
    for (const task of newSession.tasks) {
      if (task.embedding) {
        const emb = task.embedding instanceof Float32Array
          ? task.embedding
          : Array.isArray(task.embedding)
            ? new Float32Array(task.embedding)
            : new Float32Array(Object.values(task.embedding as Record<string, number>));
        if (emb.length > 0) tmpTaskLayer.setEmbedding(task.taskId, emb);
      }
      tmpTaskLayer.addTask(task);
    }
    for (const turn of newSession.turns) {
      tmpTurnLayer.addTurn(turn);
    }
    this.#store.saveIndexes(newSession.id, tmpTaskLayer.serialize(), tmpTurnLayer.serialize());

    return newSession;
  }

  /** 运行一次 turn */
  async runTurn(
    userMessage: string,
    send: StreamSender,
    workspaceRoot?: string,
    systemPrompt?: string,
    sessionId?: string,
    mode?: "agent" | "plan",
    allowedTools?: string[],
  ): Promise<Turn> {
    // 如果指定了 sessionId 且不是当前会话，切换
    if (sessionId && sessionId !== this.#session.session.id) {
      const found = await this.switchSession(sessionId);
      if (!found) {
        throw new Error(`Session not found: ${sessionId}`);
      }
    }
    this.#session.transition("thinking");
    this.#currentSender = send;

    const turn: Turn = {
      id: randomUUID(),
      timestamp: Date.now(),
      messages: [],
      indexed: false,
      fileChanges: [],
    };

    // 1. 添加用户消息
    turn.messages.push({ role: "user", content: userMessage });

    // 2. 构建上下文 (含召回)
    const allTurns = this.#session.session.turns;
    const recentTurns = this.#session.recentTurns(config.context.hotWindowTurns);

    let recallResults: RankedMemory[] = [];
    if (allTurns.length > config.context.hotWindowTurns) {
      send({ type: "recalling" });
      try {
        let queryEmbedding: Float32Array | undefined;
        if (isEmbeddingEnabled()) {
          try {
            const { getEmbedding } = await import("../llm/embedding.js");
            queryEmbedding = await getEmbedding(userMessage);
          } catch {
            // embedding 失败不影响主流程
          }
        }
        recallResults = await recall(
          userMessage,
          this.#taskLayer,
          this.#turnLayer,
          queryEmbedding,
        );
      } catch {
        // recall 失败不影响主流程
      }
      // 回溯意图：始终注入前 5 轮完整内容，补强召回结果
      if (isRecallIntent(userMessage)) {
        const fallback = buildFallbackRecall(allTurns.slice(0, 5));
        // 去重已在 recallResults 中的 turn
        const existingTurnIds = new Set(recallResults.flatMap((r) => r.turns.map((t) => t.id)));
        const newItems = fallback.filter((r) =>
          r.turns.some((t) => !existingTurnIds.has(t.id))
        );
        recallResults = [...newItems, ...recallResults];
      }
      send({ type: "context_ready" });
    }

    // 3. System prompt (含工具定义, Plan 模式下仅包含只读工具)
    const isPlanMode = mode === "plan";
    let fullSystemPrompt: string;
    try {
      fullSystemPrompt = this.#buildSystemPrompt(
        systemPrompt,
        workspaceRoot,
        isPlanMode,
        this.#session.session.id,
        allowedTools,
      );
    } catch (e) {
      const errMsg = e instanceof Error ? e.message : String(e);
      console.error("[MainAgent] buildSystemPrompt failed:", errMsg);
      send({ type: "error", message: `System prompt error: ${errMsg}` });
      return turn;
    }

    // 4. LLM stream loop
    const buildResult = this.#ctx.buildMessages(
      recentTurns,
      allTurns,
      recallResults,
      fullSystemPrompt,
    );
    const messages = buildResult.messages;
    messages.push({ role: "user", content: userMessage });

    // 发送 token 占比到前端
    send({
      type: "context_usage",
      currentTokens: buildResult.totalTokens,
      maxTokens: config.context.maxTokens,
    } as any);

    // 5. 压缩任务处理
    // 异步模式：后台 fire-and-forget
    if (buildResult.compressionTask && this.#session.session.compressionMode !== "sync") {
      this.#ctx.runBackgroundCompression(buildResult.compressionTask).catch(() => {});
    }
    // 同步模式：阻塞压缩后重建消息
    if (buildResult.compressionTask && this.#session.session.compressionMode === "sync") {
      const summary = await this.#ctx.runBlockingCompression(buildResult.compressionTask);
      if (summary) {
        // 清空 messages 并用压缩摘要 + 最后 3 个 turn 重建
        messages.length = 0;
        if (fullSystemPrompt) messages.push({ role: "system", content: fullSystemPrompt });
        messages.push({
          role: "system",
          content: `[上下文压缩摘要] 以下是对之前对话的压缩总结:\\n${summary}`,
        });
        // 注入最后 3 个 turn 的完整消息
        const preserveLast = config.compression.preserveLastTurns;
        const preserved = allTurns.slice(-preserveLast);
        for (const t of preserved) {
          for (const msg of t.messages) {
            messages.push(msg);
          }
        }
        messages.push({ role: "user", content: userMessage });
      }
    }

    // [移除自动注入] 计划执行仅在用户点击"执行计划"按钮时触发，
    // handleExecutePlan 会发送包含完整计划内容和执行规则的显式消息。
    // 移除此处自动注入，防止在未点击按钮时计划自动执行。

    let maxToolLoops = config.tools.maxToolLoops;
    // -1 表示无限循环，使用最大安全整数
    if (maxToolLoops < 0) maxToolLoops = Number.MAX_SAFE_INTEGER;
    let hadTodoWriteThisTurn = false;
    while (maxToolLoops-- > 0) {
      // 检查 steer 输入：注入到本轮上下文
      if (this.#steerInput !== null) {
        messages.push({ role: "user", content: this.#steerInput });
        turn.messages.push({ role: "user", content: this.#steerInput });
        const steered = this.#steerInput;
        this.#steerInput = null;
        send({ type: "steer_applied", content: steered });
      }

      // 跟踪流式内容
      let thinkingText = "";
      let responseText = "";
      const toolCalls: ToolCall[] = [];

      // Plan 模式：function calling 也仅暴露只读工具，避免 LLM 在 schema 中看到写工具产生矛盾
      let chatToolsRaw = isPlanMode
        ? this.#registry.getAll().filter((t) => PLAN_READONLY_TOOLS.has(t.name))
        : this.#registry.getAll();
      // RBAC 工具白名单过滤（Agent 模式）
      if (!isPlanMode && allowedTools && allowedTools.length > 0) {
        const allowedSet = new Set(allowedTools);
        chatToolsRaw = chatToolsRaw.filter((t) => allowedSet.has(t.name));
      }
      const chatTools = applyToolOverrides(chatToolsRaw);

      const assistantMsg = await this.#llm.chatStream(
        messages,
        chatTools,
        (event) => {
          // 过滤 SseParser 的 done 事件，只让 runTurn 末尾的最终 done 到达前端
          if (event.type !== "done") {
            send(event);
          }
          switch (event.type) {
            case "thinking_delta":
              thinkingText += event.content;
              break;
            case "text_delta":
              responseText += event.content;
              break;
            case "tool_call": {
              // 去重：增量流式发射导致同一 ID 的 tool_call 多次到达
              const dupIdx = toolCalls.findIndex(tc => tc.id === event.call.id);
              if (dupIdx >= 0) {
                toolCalls[dupIdx] = event.call; // 更新参数
              } else {
                toolCalls.push(event.call);
              }
              break;
            }
          }
        },
      );

      // 构建 assistant message（含 reasoning_content，DeepSeek 思考模式要求回传）
      const asstMsg: Message = {
        role: "assistant",
        content: responseText,
      };
      if (thinkingText) {
        asstMsg.reasoning_content = thinkingText;
      }
      if (toolCalls.length > 0) {
        asstMsg.tool_calls = toolCalls;
      }
      turn.messages.push(asstMsg);
      messages.push(asstMsg);

      // 无工具调用 → 结束（Plan 模式下检查是否需要自动重试）
      if (toolCalls.length === 0) {
        if (isPlanMode && !hadTodoWriteThisTurn && !isPlanContent(responseText)) {
          // 注入提醒，重新进入循环
          const reminder: Message = {
            role: "user",
            content: "You are in Plan mode. You MUST call todo_write to create a structured task list, or output a plan in '# Plan: ...' format. Do NOT output unstructured text or analysis. Re-execute now.",
          };
          messages.push(reminder);
          turn.messages.push(reminder);
          continue;
        }
        break;
      }

      // 5. 执行工具
      // 安全过滤：剔除参数为空或仍在使用临时 pending ID 的 tool call（流式 ID 变更导致的重复条目）
      const validCalls = toolCalls.filter(
        (tc) => tc?.function?.arguments?.trim() && !tc.id?.startsWith?.("pending_"),
      );
      if (validCalls.length === 0) {
        send({ type: "planning" });
        this.#session.transition("thinking");
        continue;
      }

      this.#session.transition("executing_tools");
      send({ type: "tool_executing" });

      // 让出事件循环，确保前端先渲染 "Executing..." 后再执行工具
      // React 18 自动批处理会跳过中间状态，setTimeout 不参与批处理，50ms 给渲染留足时间
      await new Promise<void>(r => setTimeout(r, 50));

      // 分离 todo_write 与其他工具：优先执行 todo_write 以尽快推送 UI 更新
      const todoWriteCalls = validCalls.filter((c) => c.function?.name === "todo_write");
      const otherCalls = validCalls.filter((c) => c.function?.name !== "todo_write");

      const processResults = (calls: ToolCall[], results: import("../types.js").ToolResult[]) => {
        for (let i = 0; i < calls.length; i++) {
          const result = results[i];
          const toolMsg: Message = {
            role: "tool",
            content: buildToolContent(result),
            tool_call_id: calls[i].id,
          };
          messages.push(toolMsg);
          turn.messages.push(toolMsg);
          send({
            type: "tool_result",
            result: result ?? { success: false, output: "", error: "missing result" },
            callId: calls[i].id,
          });
        }
      };

      // 1. 先执行 todo_write，立即发送 todo_update（不等其他工具）
      if (todoWriteCalls.length > 0) {
        const todoResults = await this.#executor.execute(todoWriteCalls, config.tools.permissionMode);
        processResults(todoWriteCalls, todoResults);

        hadTodoWriteThisTurn = true;
        const todos = loadTodos(this.#session.session.id);
        send({ type: "todo_update", todos });

        // 同步发送 plan_step_update，让前端 Plan 状态行实时更新（含整体状态：completed/failed/executing）
        const planAfterWrite = readPlanFile(this.#session.session.id);
        if (planAfterWrite) {
          send({ type: "plan_step_update", plan: planAfterWrite } as any);
        }

        // Plan 模式下，若尚无 plan.md，自动从 todos 生成 Plan
        if (isPlanMode && todos.length > 0) {
          const existingPlan = readPlanFile(this.#session.session.id);
          if (!existingPlan) {
            const planFromTodos: PlanFile = {
              title: todos[0].content.length > 50 ? todos[0].content.slice(0, 50) + "..." : todos[0].content,
              objective: todos.map(t => `- ${t.content}`).join("\n"),
              steps: todos.map((t, i) => ({
                index: i + 1,
                description: t.content,
                status: t.status === "completed" ? "done" as const : "pending" as const,
                deps: t.dependencies ?? [],
                risk: "low" as const,
              })),
              status: "draft",
            };
            savePlanFile(this.#session.session.id, planFromTodos);
            send({ type: "plan_generated", plan: planFromTodos, rawContent: "" } as any);
          }
        }
      }

      // 2. 再执行其他工具
      // 分离 subagent_explore 与普通工具
      const subAgentCalls = otherCalls.filter((c) => c.function?.name === "subagent_explore");
      const normalCalls = otherCalls.filter((c) => c.function?.name !== "subagent_explore");

      // 执行 subagent_explore（并行，各自独立 LLM 循环）
      if (subAgentCalls.length > 0) {
        const subResults = await Promise.all(
          subAgentCalls.map((call) => this.#runSubAgent(call, send)),
        );
        processResults(subAgentCalls, subResults);
      }

      // 执行普通工具 — 逐个执行并立即发送结果（diff 实时可见）
      if (normalCalls.length > 0) {
        const isAsk = config.tools.permissionMode === "ask";
        const tasks = normalCalls.map(async (call) => {
          const [result] = await this.#executor.execute(
            [call],
            config.tools.permissionMode,
            (ev) => send({ type: "tool_progress", callId: call.id, filePath: ev.filePath, preview: ev.preview }),
          );
          processResults([call], [result]);
        });
        // ask 模式：顺序执行避免多个权限弹窗同时出现
        // yolo 模式：并行执行但各自独立发送结果
        if (isAsk) {
          for (const task of tasks) await task;
        } else {
          await Promise.all(tasks);
        }
      }

      // 收集文件变更
      for (const toolCall of validCalls) {
        if (
          toolCall.function?.name === "EditFile" ||
          toolCall.function?.name === "WriteFile"
        ) {
          try {
            const args = JSON.parse(toolCall.function.arguments);
            if (args.file_path && !turn.fileChanges?.includes(args.file_path)) {
              turn.fileChanges?.push(args.file_path);
            }
          } catch { /* ignore parse errors */ }
        }
      }

      // 通知前端：工具已执行完毕，正在规划下一步
      send({ type: "planning" });

      this.#session.transition("thinking");
    }

    // 6. 完成 turn
    this.#session.addTurn(turn);
    this.#session.transition("done");

    // 7. 持久化
    this.#store.save(this.#session.session);
    this.#store.saveIndexes(
      this.#session.session.id,
      this.#taskLayer.serialize(),
      this.#turnLayer.serialize(),
    );

    // 8. 异步索引 (不阻塞)
    this.#indexer.index(turn);

    // 9. 先通知 turn 完成（重置 sending 状态），再发 Plan 事件（渲染按钮）
    send({ type: "done" });

    // 10. Plan 文件处理
    // Plan 模式完成：检查响应中是否包含计划格式，是则写入 plan.md 并通知前端
    if (isPlanMode) {
      const assistantText = turn.messages
        .filter((m) => m.role === "assistant")
        .map((m) => m.content)
        .join("\n");
      if (isPlanContent(assistantText)) {
        const plan = parsePlanFile(assistantText);
        if (plan) {
          const sid = this.#session.session.id;
          savePlanFile(sid, plan);
          send({
            type: "plan_generated",
            plan,
            rawContent: assistantText,
          } as any);
        }
      }
    } else {
      // Agent 模式完成：检查 plan 文件是否有更新，通知前端刷新
      const sid = this.#session.session.id;
      const currentPlan = readPlanFile(sid);
      if (currentPlan) {
        // 反向同步 plan.md → todos.json，确保前端 Todo 面板与 plan.md 一致
        syncPlanToTodos(sid, currentPlan);
        send({
          type: "plan_step_update",
          plan: currentPlan,
        } as any);
      }
    }

    this.#currentSender = null;

    // 11. 如有持久化的 todos，通知前端
    {
      const todos = loadTodos(this.#session.session.id);
      if (todos.length > 0) {
        send({ type: "todo_update", todos });
      }
    }

    return turn;
  }

  /**
   * 执行 subagent_explore 工具调用。
   *
   * 为子Agent 运行独立的 LLM 循环，仅暴露只读工具。
   * 并行安全：每个子Agent 独立创建 messages 数组和 LlmClient 实例。
   */
  async #runSubAgent(call: ToolCall, send: StreamSender): Promise<ToolResult> {
    // 解析 prompt 参数
    let prompt: string;
    try {
      const args = JSON.parse(call.function.arguments);
      prompt = args.prompt as string;
    } catch {
      return {
        success: false,
        output: "",
        error: "subagent_explore: failed to parse prompt argument",
      };
    }

    if (!prompt?.trim()) {
      return {
        success: false,
        output: "",
        error: "subagent_explore: prompt is empty",
      };
    }

    // 截取 prompt 前 100 字符用于前端预览
    const promptPreview = prompt.length > 100 ? prompt.slice(0, 100) + "..." : prompt;

    // 通知前端：子Agent 开始
    send({ type: "subagent_start", callId: call.id, prompt: promptPreview });

    const trace: SubAgentTrace[] = [];
    const messages: Message[] = [
      { role: "system", content: getPromptOverride("subagent.explore") ?? SUBAGENT_SYSTEM_PROMPT },
      { role: "user", content: prompt },
    ];

    // 过滤只读工具，并排除 subagent_explore 自身（防止递归）
    const readOnlyToolsRaw = this.#registry
      .getAll()
      .filter(
        (t) =>
          SUBAGENT_READONLY_TOOLS.has(t.name) &&
          t.name !== "subagent_explore",
      );
    const readOnlyTools = applyToolOverrides(readOnlyToolsRaw);

    // 子Agent 的 LLM 循环（上限可配置，默认 30；WARN_AT/FORCE_AT 可独立调整）
    const maxLoops = Math.max(5, config.tools.subAgentMaxLoops ?? 30);
    const warnPercent = Math.max(10, Math.min(95, config.tools.subAgentWarnAtPercent ?? 80));
    const forceOffset = Math.max(1, Math.min(10, config.tools.subAgentForceAtOffset ?? 1));
    const WARN_AT = Math.max(2, Math.floor(maxLoops * warnPercent / 100));
    const FORCE_AT = maxLoops - forceOffset;
    let conclusion = "";

    for (let loop = 0; loop < maxLoops; loop++) {
      // 接近上限时注入提醒，引导子Agent 产出结论而非继续探索
      if (loop === WARN_AT) {
        const remaining = maxLoops - loop;
        messages.push({
          role: "user",
          content:
            `[SYSTEM] You have ${remaining} rounds remaining. Prioritize wrapping up. ` +
            "In your next response, produce a structured conclusion covering all findings so far. " +
            "Structure: ## Summary → ## Files Found → ## Architecture / Patterns → ## Key Code Snippets.",
        });
      }

      // 通过 onEvent 回调收集流式输出（chatStream 返回值是空壳）
      let subResponseText = "";
      const subToolCalls: ToolCall[] = [];

      const assistantMsg = await this.#llm.chatStream(
        messages,
        loop >= FORCE_AT ? [] : readOnlyTools, // 末轮不给工具，强制产出结论
        (event) => {
          switch (event.type) {
            case "text_delta":
              subResponseText += event.content;
              // 流式文本实时推送给前端
              send({ type: "subagent_text", callId: call.id, content: event.content });
              break;
            case "tool_call": {
              const dupIdx = subToolCalls.findIndex((tc) => tc.id === event.call.id);
              if (dupIdx >= 0) subToolCalls[dupIdx] = event.call;
              else subToolCalls.push(event.call);
              break;
            }
          }
        },
      );

      // thinking 由 #buildResponseMessage 从 parser.thinkingText 赋值，不受上述影响
      const thinkingText = assistantMsg.reasoning_content ?? "";
      if (thinkingText) {
        trace.push({ type: "thinking", content: thinkingText.slice(0, 500) });
        send({
          type: "subagent_delta",
          callId: call.id,
          trace: { type: "thinking", content: thinkingText.slice(0, 200) + (thinkingText.length > 200 ? "..." : "") },
        });
      }

      const responseText = subResponseText;
      const toolCalls = subToolCalls;

      // 推入 assistant 消息
      const asstMsg: Message = {
        role: "assistant",
        content: responseText,
      };
      if (thinkingText) asstMsg.reasoning_content = thinkingText;
      if (toolCalls.length > 0) asstMsg.tool_calls = toolCalls;
      messages.push(asstMsg);

      // 无工具调用 → 子Agent 完成了探索，提取结论
      if (toolCalls.length === 0) {
        conclusion = responseText;
        break;
      }

      // 末轮（FORCE_AT）：即使 LLM 产出 tool_calls 也不执行，
      // 直接用已有文本作为结论（已在上面不给工具时尽量避免了 tool_calls）
      if (loop >= FORCE_AT) {
        conclusion = responseText || "(no conclusion text produced)";
        break;
      }

      // 执行只读工具
      for (const tc of toolCalls) {
        const tool = this.#registry.get(tc.function.name);
        if (!tool) {
          const errMsg = `Unknown tool: ${tc.function.name}`;
          trace.push({ type: "tool_result", toolName: tc.function.name, toolStatus: "error", content: errMsg });
          messages.push({
            role: "tool",
            content: errMsg,
            tool_call_id: tc.id,
          });
          continue;
        }

        // 记录工具调用
        let argsPreview = "";
        try {
          const parsed = JSON.parse(tc.function.arguments);
          // 截取有意义的前几个 key
          const keys = Object.keys(parsed).slice(0, 3);
          argsPreview = keys.map((k) => `${k}=${String(parsed[k]).slice(0, 40)}`).join(", ");
          if (Object.keys(parsed).length > 3) argsPreview += ", ...";
        } catch {
          argsPreview = tc.function.arguments.slice(0, 80);
        }

        trace.push({
          type: "tool_call",
          toolName: tc.function.name,
          toolArgs: argsPreview,
        });

        // 通知前端
        send({
          type: "subagent_delta",
          callId: call.id,
          trace: {
            type: "tool_call",
            toolName: tc.function.name,
            toolArgs: argsPreview,
          },
        });

        // 执行工具
        try {
          const args = JSON.parse(tc.function.arguments);
          const result = await tool.execute(args);

          const status = result.success ? "completed" as const : "error" as const;
          const summary = result.success
            ? result.output.slice(0, 300)
            : (result.error ?? "unknown error").slice(0, 300);

          trace.push({
            type: "tool_result",
            toolName: tc.function.name,
            toolStatus: status,
            content: summary,
          });

          send({
            type: "subagent_delta",
            callId: call.id,
            trace: {
              type: "tool_result",
              toolName: tc.function.name,
              toolStatus: status,
              content: summary,
            },
          });

          messages.push({
            role: "tool",
            content: result.success ? result.output : `Error: ${result.error}`,
            tool_call_id: tc.id,
          });
        } catch (err) {
          const errMsg = err instanceof Error ? err.message : String(err);
          trace.push({
            type: "tool_result",
            toolName: tc.function.name,
            toolStatus: "error",
            content: errMsg,
          });
          messages.push({
            role: "tool",
            content: `Error: ${errMsg}`,
            tool_call_id: tc.id,
          });
        }
      }
    }

    // 兜底：如果循环耗尽仍未产出结论（理论上 FORCE_AT 机制已覆盖，此处为安全网）
    if (!conclusion) {
      conclusion =
        "Exploration stopped at loop limit. " +
        "Partial findings were collected but could not be summarized. " +
        "Consider splitting the task into smaller subagent_explore calls.";
    }

    // 通知前端：子Agent 完成
    send({ type: "subagent_end", callId: call.id, conclusion });

    return {
      success: true,
      output: conclusion,
      trace,
    };
  }

  #buildSystemPrompt(
    custom: string | undefined,
    workspaceRoot?: string,
    isPlanMode?: boolean,
    sessionId?: string,
    allowedTools?: string[],
  ): string {
    const allTools = this.#registry.toOpenAIFormat();
    // Plan 模式：仅提供只读工具
    let tools = isPlanMode
      ? allTools.filter((t) => PLAN_READONLY_TOOLS.has(t.function.name))
      : allTools;
    // RBAC 工具白名单过滤（Agent 模式）
    if (!isPlanMode && allowedTools && allowedTools.length > 0) {
      const allowedSet = new Set(allowedTools);
      tools = tools.filter((t) => allowedSet.has(t.function.name));
    }
    // 应用工具描述覆盖
    const toolDescs = tools
      .map((t) => {
        const name = t.function.name;
        const overrideKey = `tool.${name}`;
        const overriddenDesc = getPromptOverride(overrideKey);
        const desc = overriddenDesc ?? t.function.description;
        return `${name}(${Object.keys(t.function.parameters.properties ?? {}).join(", ")}): ${desc}`;
      })
      .join("\n");

    const wsRoot = workspaceRoot ?? process.cwd();

    // system.main 覆盖：完全替换整个 system prompt
    const systemOverride = getPromptOverride("system.main");

    if (isPlanMode) {
      const sid = sessionId ?? this.#session.session.id;
      const planPath = getPlanPath(sid);
      // plan.system 覆盖
      const planOverride = getPromptOverride("plan.system");
      if (planOverride) {
        return planOverride
          .replaceAll("{workspaceRoot}", wsRoot)
          .replaceAll("{sessionId}", sid)
          .replaceAll("{planFilePath}", planPath)
          .replaceAll("{toolDescs}", toolDescs);
      }
      return buildPlanSystemPrompt(toolDescs, wsRoot, sid, planPath);
    }

    // 构建 Skills/Rules 注入块（开关关闭时返回 null）
    const skillsBlock = buildSkillsBlock(config.skills, wsRoot);
    const rulesBlock = buildRulesBlock(config.rules, wsRoot);

    // 如果有 system.main 覆盖，直接使用（替换动态变量）
    if (systemOverride) {
      return systemOverride
        .replaceAll("{workspaceRoot}", wsRoot)
        .replaceAll("{writableRoot}", config.tools.writableRoot)
        .replaceAll("{toolDescs}", toolDescs)
        .replaceAll("{skillsBlock}", skillsBlock ?? "")
        .replaceAll("{rulesBlock}", rulesBlock ?? "");
    }

    // 使用与原代码完全一致的扁平数组 join，保证开关关闭时输出零差异
    const lines: Array<string | null> = [
      custom ?? "",
      `你是一个运行在 CodeDash(由ueui开发的智能体)上的专业软件工程 AI 助手。`,
      `工作目录: ${wsRoot}`,
      `可写回退: ${config.tools.writableRoot} (当工作目录只读时自动使用)`,
      ``,
      `你有以下工具:`,
      toolDescs,
      ``,
      skillsBlock,
      rulesBlock,
      `行为规范:`,
      `- 先思考你需要什么信息，再行动`,
      `- 可以并行调用的工具请一起调用`,
      `- 优先选择最小、最安全的修改`,
      `- 将你的推理过程放在 <thinking> 标签内`,
      `- 所有文件路径必须使用绝对路径，工作目录为: ${wsRoot}`,
      `- 写文件工具在 Docker 只读环境会自动回退到可写临时目录`,
    ];

    return lines.filter((l): l is string => l !== null).join("\n");
  }
}

/** 根据当前 workspaceRoot 过滤并构建 Skills 注入文本 */
function buildSkillsBlock(
  skillsCfg: typeof config.skills,
  workspaceRoot: string,
): string | null {
  try {
    if (!skillsCfg?.enabled || !Array.isArray(skillsCfg.items)) return null;
    // 过滤：scope 非 off，且 project scope 需匹配当前 workspaceRoot
    const filtered = skillsCfg.items.filter((item) => {
      if (!item) return false;
      if (item.scope === "off") return false;
      if (item.scope === "global") return true;
      if (item.scope === "project") {
        return item.workspaceRoot === workspaceRoot;
      }
      return false;
    });
    if (filtered.length === 0) return null;

    const lines = filtered.map((item) => {
      const skillPath = skillsCfg.folderPath
        ? `${skillsCfg.folderPath}/${item.folderName}/Skill.md`
        : `${item.folderName}/Skill.md`;
      return [
        `### Skill: ${item.name}`,
        `- 描述: ${item.desc}`,
        `- 触发条件: ${item.when}`,
        `- 路径: ${skillPath}`,
        `（若需要了解此 Skill 的详细信息，请自行读取上述路径中的 Skill.md 文件）`,
      ].join("\n");
    });

    return `## Skills（可用技能）\n${lines.join("\n\n")}`;
  } catch (e) {
    console.error("[MainAgent] buildSkillsBlock failed:", e);
    return null;
  }
}

/** 根据当前 workspaceRoot 过滤并构建 Rules 注入文本 */
function buildRulesBlock(
  rulesCfg: typeof config.rules,
  workspaceRoot: string,
): string | null {
  try {
    if (!rulesCfg?.enabled || !Array.isArray(rulesCfg.items)) return null;
    // 过滤：scope 非 off，且 project scope 需匹配当前 workspaceRoot
    const filtered = rulesCfg.items.filter((item) => {
      if (!item) return false;
      if (item.scope === "off") return false;
      if (item.scope === "global") return true;
      if (item.scope === "project") {
        return item.workspaceRoot === workspaceRoot;
      }
      return false;
    });
    if (filtered.length === 0) return null;

    const lines = filtered.map((item) => {
      return `### Rule: ${item.name}\n${item.content}`;
    });

    return `## Rules（规则）\n${lines.join("\n\n")}`;
  } catch (e) {
    console.error("[MainAgent] buildRulesBlock failed:", e);
    return null;
  }
}