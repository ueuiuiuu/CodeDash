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
  SessionOrigin,
  ToolResult,
  ContentPart,
  ChatImageRef,
  SubAgentTrace,
  ProjectType,
} from "../types.js";
import { contentToStr } from "../types.js";
import { config, isEmbeddingEnabled } from "../config.js";
import { SessionManager } from "../session/session.js";
import { SessionStore, normalizeSessionOrigin } from "../session/session-store.js";
import { LlmClient } from "../llm/client.js";
import { ToolRegistry } from "../tools/registry.js";
import { langfuseTools, LANGFUSE_TOOL_NAMES } from "../tools/builtins/langfuse-tools.js";
import { WEB_TOOL_NAMES, isWebToolName } from "../tools/builtins/web-tools.js";
import { buildLangfuseSystemPrompt } from "../langfuse/langfuse-prompt.js";
import { addSpan, beginTurn, endSpan, endTurn, isCollecting, rootSpanId } from "../trace/tracer.js";
import { ToolExecutor, parallelWithLimit } from "../tools/executor.js";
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
import { buildStudySystemPrompt } from "../learn/learn-prompt.js";
import { loadTodos, updateTodos, syncPlanToTodos } from "../plan/todo-manager.js";
import { createTodoWriteTool } from "../tools/builtins/todo-write.js";
import { codeSearchTool, setCodeIndexer } from "../tools/builtins/code-search.js";
import { CodeIndexer } from "../code-search/indexer.js";
import { isUdashSourceDir } from "../code-search/scanner.js";
import type { PlanFile, TodoItem } from "../plan/types.js";
import type { AgentSpec as WorkflowAgentSpec } from "../workflow/types.js";
import { WorkflowEngine, type SpawnAgentFn } from "../workflow/engine.js";
import { scanProject } from "../init/project-scanner.js";
import { saveAutoMemory, loadAutoMemories, cleanAutoMemory } from "../memory/auto-memory.js";

// Plan 模式允许的只读工具集
const PLAN_READONLY_TOOLS = new Set([
  "ReadFile", "Grep", "Glob", "WebFetch", "expand_turn", "todo_write", "code_search", "ask_user",
  // 联网检索是纯读操作，规划阶段查资料正好用得上
  "web_search", "web_read_page",
]);

/**
 * study 模式专属工具（题库读写 + 提取产物）。
 * 这些工具只在 study 模式暴露 —— 否则普通项目的工具面会混进一堆题库操作，
 * 既浪费 token 也会诱导模型误用。过滤点有两处：runTurn 的流式工具面与
 * #buildSystemPrompt 的工具清单，两处必须同步。
 */
const STUDY_ONLY_TOOLS = new Set([
  "bank_search",
  "bank_get_question",
  "bank_list_folders",
  "bank_add_folder",
  "bank_add_question",
  "bank_update_question",
  "bank_delete_question",
  "save_explanation",
  "show_artifact",
  "record_read",
  "record_write_entry",
  "record_delete_entry",
  "record_write_todo",
]);

/**
 * Langfuse 助手专属工具（控制台操作）。
 *
 * 与 study 模式同理必须做隔离：这些工具的名字与语义都只对 Langfuse 控制台成立
 * （数据集、评测器、任务、追踪），混进普通项目的工具面会浪费 token 并诱导误用。
 * 反过来，langfuse 模式下只暴露这一组 —— 助手不需要读写用户的代码文件。
 *
 * 名字集中放在 tools/builtins/langfuse-tools.ts，这里引用而不是再抄一遍，
 * 避免"加了工具但忘了加进白名单"这种漏配。
 */
const LANGFUSE_TOOLS = new Set<string>([
  ...LANGFUSE_TOOL_NAMES,
  // 控制台助手同样需要联网：查 Langfuse 用法、核实评测指标口径都要它。
  // 联网工具不属于 langfuse 专属，但在 langfuse 模式下必须显式放行。
  ...WEB_TOOL_NAMES,
  "ask_user",
]);

/**
 * Langfuse 控制台**专属**工具：只该在 langfuse 模式出现。
 *
 * 普通模式要排除的是这一组，而不是 LANGFUSE_TOOLS —— 后者还包含联网这类
 * 所有模式通用的工具，拿它来排除会把联网工具一起从普通模式里剔掉。
 */
const LANGFUSE_ONLY_TOOLS = new Set<string>([...LANGFUSE_TOOL_NAMES]);

/**
 * study 模式允许的全部工具：题库工具 + 通用读写/检索工具。
 * 刻意不含 Bash、浏览器与桌面控制类工具 —— 学习场景用不到，且风险高。
 */
const STUDY_TOOLS = new Set([  ...STUDY_ONLY_TOOLS,
  "ReadFile",
  "WriteFile",
  "CreateFile",
  "EditFile",
  "EditLine",
  "Grep",
  "Glob",
  "WebFetch",
  "code_search",
  "todo_write",
  "expand_turn",
  // 联网工具：学习场景查资料很有价值，且是纯读操作
  "web_search",
  "web_read_page",
  // 出题前用来确认题型组合 / 题量 / 抽取要求的选择卡片
  "ask_user",
]);

// SubAgent 只读工具集（不含 todo_write、不含 subagent_explore 自身、不含写工具）
const SUBAGENT_READONLY_TOOLS = new Set([
  "ReadFile", "Grep", "Glob", "WebFetch",
  "code_search", "expand_turn",
  "browser_navigate", "browser_snapshot",
  // 探索型子 Agent 常要查外部资料，联网检索与抓取都是纯读
  "web_search", "web_read_page",
]);

/** Workflow 子 Agent 工具访问级别 */
const WORKFLOW_TOOL_SETS: Record<string, Set<string>> = {
  "read": new Set([
    "ReadFile", "Grep", "Glob", "WebFetch", "web_search", "web_read_page",
    "code_search", "expand_turn",
    "browser_navigate", "browser_snapshot", "browser_click", "browser_type",
    "browser_scroll", "browser_wait", "browser_screenshot",
  ]),
  "write": new Set([
    "ReadFile", "Grep", "Glob", "WebFetch", "web_search", "web_read_page",
    "code_search", "expand_turn",
    "browser_navigate", "browser_snapshot", "browser_click", "browser_type",
    "browser_scroll", "browser_wait", "browser_screenshot",
    "EditFile", "WriteFile", "CreateFile",
  ]),
  "bash": new Set([
    "ReadFile", "Grep", "Glob", "WebFetch", "web_search", "web_read_page",
    "code_search", "expand_turn",
    "EditFile", "WriteFile", "CreateFile",
    "Bash",
  ]),
};

/** MCP 插件工具的统一前缀：McpManager 以 `mcp_{插件名}_{工具名}` 注册 */
const MCP_TOOL_PREFIX = "mcp_";

// ============================================================
// 追踪埋点辅助
// ============================================================

/** 单个字段在追踪里的最大留存长度，防止把整份上下文塞进 SQLite */
const TRACE_FIELD_LIMIT = 8000;
/** 最多留存多少条消息（保留最近的） */
const TRACE_MESSAGE_LIMIT = 20;

function truncateForTrace(value: string): string {
  if (value.length <= TRACE_FIELD_LIMIT) return value;
  return value.slice(0, TRACE_FIELD_LIMIT) + `\n…（已截断，原长 ${value.length} 字符）`;
}

/**
 * 把多模态 content 压成可读文本：保留文字部分，图片用占位标注。
 *
 * 之前统一输出 "[多模态内容]"，带图的用户消息在追踪里连文字都看不到 ——
 * 排查"模型到底看到了什么"时等于两眼一抹黑。
 */
function traceContentOf(content: string | ContentPart[]): string {
  if (typeof content === "string") return truncateForTrace(content);
  return content
    .map((part) => {
      if (part.type === "text") return truncateForTrace(part.text);
      if (part.type === "file") return `[图片 ${part.file_id}]`;
      return "[图片]";
    })
    .filter((s) => s.length > 0)
    .join("\n");
}

/**
 * 把发给模型的 messages 压成一个适合落库的形状。
 *
 * 为什么不原样存：一轮对话的上下文常常有几百 KB（含工具定义与历史），
 * 每次模型调用都存全量会让追踪库迅速膨胀；而追踪的用途是"看清发生了什么"，
 * 不是"完整归档"。所以每条消息截断，非 system 的只保留最近若干条。
 *
 * 但 **system 消息必须全留**：分层记忆注入的冷/热摘要、召回结果、时间线
 * 全部在 system 里，而且都排在数组最前面。如果只保留"最后 N 条"，
 * 这些注入内容会被整段丢掉——追踪里就只剩"这轮花了多少 token"，
 * 既看不出上下文长什么样，也回答不了"第 12 轮注入的摘要原文是什么"。
 */
function compactMessages(messages: Message[]): unknown {
  const systems = messages.filter((m) => m.role === "system");
  const nonSystem = messages.filter((m) => m.role !== "system");
  const tail = nonSystem.slice(-TRACE_MESSAGE_LIMIT);
  const kept = [...systems, ...tail].map((m) => ({
    role: m.role,
    content: traceContentOf(m.content),
    tool_calls: m.tool_calls?.map((tc) => ({
      name: tc.function.name,
      arguments: truncateForTrace(tc.function.arguments),
    })),
    tool_call_id: m.tool_call_id,
  }));
  return {
    messageCount: messages.length,
    /** 注入的 system 消息条数：热窗口/暖层/冷层摘要、召回结果、时间线都在这些里 */
    systemCount: systems.length,
    /** 非 system 消息里没有留存的条数（太老的对话轮次） */
    omittedNonSystem: Math.max(0, nonSystem.length - tail.length),
    totalChars: messages.reduce(
      (sum, m) => sum + (typeof m.content === "string" ? m.content.length : 0),
      0,
    ),
    messages: kept,
  };
}

/** 解析工具参数；失败时原样返回字符串，便于排查 */
function safeJsonParse(raw: string | undefined): unknown {
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return truncateForTrace(raw);
  }
}

/** 是否为 MCP 插件注册的工具 */
function isMcpTool(name: string): boolean {
  return name.startsWith(MCP_TOOL_PREFIX);
}

/**
 * 按当前模式挑选暴露给模型的工具面。
 *
 * 过滤关口有三处（Plan 白名单 / Study 白名单 / RBAC 白名单），必须保持一致，
 * 否则同一个工具会在 system prompt 里出现、在 function calling 里却被剔除。
 * MCP 插件工具（mcp_ 前缀）在三种模式下都直接放行 —— 它们只在该插件正在运行时
 * 才存在于注册表里，所以「能不能用」由插件自身的启停决定，而不是 RBAC 名单。
 *
 * 注意 RBAC 过滤在 Plan 模式下不生效（Plan 的只读语义只由 PLAN_READONLY_TOOLS 控制）。
 */
function selectToolFace<T>(
  all: T[],
  nameOf: (t: T) => string,
  opts: { isPlanMode?: boolean; isStudyMode?: boolean; isLangfuseMode?: boolean; allowedTools?: string[] },
): T[] {
  const { isPlanMode, isStudyMode, isLangfuseMode, allowedTools } = opts;
  let tools = all.filter((t) => {
    const n = nameOf(t);
    if (isMcpTool(n)) return true;
    // 联网开关关闭时整体下架：模型看不到工具，也就不会去调
    if (!config.web.enabled && isWebToolName(n)) return false;
    if (isPlanMode) return PLAN_READONLY_TOOLS.has(n);
    if (isStudyMode) return STUDY_TOOLS.has(n);
    // langfuse 助手只干控制台的事，给它读写文件的工具没有意义，还会让它分心
    if (isLangfuseMode) return LANGFUSE_TOOLS.has(n);
    return !STUDY_ONLY_TOOLS.has(n) && !LANGFUSE_ONLY_TOOLS.has(n);
  });
  if (!isPlanMode && allowedTools && allowedTools.length > 0) {
    const allowedSet = new Set(allowedTools);
    tools = tools.filter((t) => {
      const n = nameOf(t);
      return allowedSet.has(n) || isMcpTool(n);
    });
  }
  return tools;
}

/** 获取用户自定义的提示词覆盖值。返回 null 表示使用默认值 */
function getPromptOverride(key: string): string | null {
  const ov = config.promptOverrides[key];
  return ov?.customValue ?? null;
}

/**
 * 解析"这一轮该用哪段提示词"，按优先级：
 *   1. 调用方传进来的覆盖（Langfuse 控制台激活的版本）
 *   2. 全局 config.promptOverrides（UDash 设置页里配的）
 *   3. 都没有 → null，调用方回退到内置默认值
 *
 * 之所以要第 1 层：控制台激活一个提示词版本不该改掉主界面聊天的提示词，
 * 所以它只能影响这一次调用，不能写全局配置。
 */
function makeOverrideResolver(
  callOverrides?: Record<string, string>,
): (key: string) => string | null {
  return (key: string) => {
    const fromCall = callOverrides?.[key];
    if (typeof fromCall === "string" && fromCall.trim()) return fromCall;
    return getPromptOverride(key);
  };
}

/** 对工具列表应用描述覆盖 */
function applyToolOverrides(
  tools: import("../types.js").ToolDef[],
  overrideOf: (key: string) => string | null = getPromptOverride,
): import("../types.js").ToolDef[] {
  return tools.map((t) => {
    const desc = overrideOf(`tool.${t.name}`);
    if (desc) {
      return { ...t, description: desc };
    }
    return t;
  });
}

// SubAgent 系统提示词
const SUBAGENT_SYSTEM_PROMPT = `You are a read-only code exploration sub-agent. Your job is to thoroughly investigate a codebase and return a structured, self-contained conclusion to the parent agent.

⛔ CRITICAL RULES
- You have ONLY read tools: ReadFile, Grep, Glob, WebFetch, code_search, expand_turn
- You CANNOT modify files, execute commands, call subagent_explore, or use Computer Use tools
- The parent agent CANNOT see your tool calls or intermediate trace — your conclusion is the ONLY output
- Never say "see trace above" or "findings above" — everything must be in the final report
- Tool budget: ~10-15 calls max. Be efficient — every tool call should directly contribute to answering the question.

🎯 EXPLORATION STRATEGY
1. Map the territory (2-3 calls): Start with Glob/Grep to locate relevant files
2. Read selectively (3-5 calls): Read the most important files deeply
3. Verify (1-2 calls): Confirm findings with targeted reads/greps
4. Synthesize: Write the conclusion

Efficiency tips:
- Use Grep with specific patterns, NOT ReadFile on large files to search
- Prefer Glob to find files by extension/name pattern
- If you find a key file, read it immediately — don't queue it for later
- Do NOT call tools just to collect data — call them to ANSWER the question

📋 REQUIRED CONCLUSION FORMAT

## Summary
Brief 2-3 sentence overview of what was found and its significance.

## Files Found
- \`absolute/path\` — description
- ...

## Architecture / Patterns
Key architectural patterns, data flows, module relationships, design decisions.

## Key Code Snippets
Relevant excerpts with file paths and line numbers. Include the most important ~3-5 snippets.

## Missing / Uncertain
- Any areas the parent agent should verify manually
- Any assumptions made
- Anything explicitly NOT covered`;

export type StreamSender = (event: StreamEvent) => void;

export type QueuedOperation = {
  id: string;
  message: string;
  sessionId?: string;
  workspaceRoot?: string;
  systemPrompt?: string;
  mode?: "agent" | "plan" | "study" | "langfuse";
  allowedTools?: string[];
  /**
   * 这一次调用专用的提示词覆盖（含系统提示词与 `tool.<名字>` 的工具描述）。
   * 与全局 config.promptOverrides 的区别：只影响这一轮，不改全局设置 ——
   * Langfuse 控制台里的"在控制台激活某版提示词"就是靠它实现的，
   * 否则激活一个版本会把主界面聊天的提示词也一起改掉。
   */
  promptOverrides?: Record<string, string>;
  /** 随本轮一起发送的图片（Files API 引用） */
  images?: ChatImageRef[];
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

/** Per-session worker 状态，完全独立，无全局状态依赖 */
type WorkerState = {
  queue: QueuedOperation[];
  active: boolean;
  session: SessionManager;
  taskLayer: TaskLayer;
  turnLayer: TurnLayer;
  ctx: ContextManager;
  steerInput: string | null;
  indexer: IndexerAgent;
  currentSender: StreamSender | null;
};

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

  #toolApproveQueue: Array<{
    approve: () => void;
    reject: () => void;
    toolName: string;
    args: string;
    toolId: string;
  }> = [];

  // 消息缓冲队列 — per-session 并发，每个 worker 独立运行
  #activeSessionId: string | null = null;
  #workers = new Map<string, WorkerState>();
  #steerInput_global: string | null = null;
  get #currentSender(): StreamSender | null {
    for (const [, w] of this.#workers) {
        if (w.active && w.currentSender) return w.currentSender;
    }
    return this.#notificationSender;
  }
  #notificationSender: StreamSender | null = null;

  // 已扫描的项目工作目录（避免重复扫描）
  #scannedWorkspaces: Set<string> = new Set();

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
    // 注册 workflow_run 工具 — multi-agent 工作流编排
    {
      name: "workflow_run",
      description:
        "Execute a multi-agent workflow. Spawns multiple sub-agents in parallel, sequential, pipeline, or loop mode. " +
        "Use this for complex multi-step tasks that benefit from parallel exploration or staged processing. " +
        "Returns a structured summary of all agent results. " +
        "Example: `{\"name\":\"audit\",\"steps_json\":\"[{\\\"type\\\":\\\"parallel\\\",\\\"agents\\\":[{\\\"name\\\":\\\"auth\\\",\\\"prompt\\\":\\\"Find auth code\\\",\\\"tools\\\":\\\"read\\\"}]}]\"}`",
      parameters: {
        type: "object",
        properties: {
          name: { type: "string", description: "Workflow name", maxLength: 100 },
          description: { type: "string", description: "What this workflow does" },
          steps_json: {
            type: "string",
            description:
              "JSON array of workflow steps. Each step has a `type` field: \"parallel\", \"sequential\", \"pipeline\", or \"loop\".\n" +
              "- parallel: `{\"type\":\"parallel\", \"agents\":[{name, prompt, tools}]}` — all agents run concurrently\n" +
              "- sequential: `{\"type\":\"sequential\", \"agents\":[{name, prompt, tools}]}` — agents run one after another\n" +
              "- pipeline: `{\"type\":\"pipeline\", \"items\":[\"item1\",...], \"stages\":[{name, promptTemplate}]}` — items pass through stages. promptTemplate supports {{item}}, {{prevResult}}, {{index}}\n" +
              "- loop: `{\"type\":\"loop\", \"agent\":{name, prompt, tools}, \"maxIterations\":5}` — repeat agent until target count reached\n" +
              "tools field: \"read\" (only read tools), \"write\" (read+edit+create), \"bash\" (read+write+bash), \"all\" (all tools)",
          },
        },
        required: ["name", "steps_json"],
      },
      requiresApproval: false,
      execute: async (args, _options) => {
        const { name, description, steps_json } = args as { name: string; description?: string; steps_json: string };
        let steps: any[];
        try {
          steps = JSON.parse(steps_json);
        } catch {
          return { success: false, output: "", error: `workflow_run: failed to parse steps_json. Invalid JSON: ${(steps_json ?? "").slice(0, 200)}` };
        }
        if (!Array.isArray(steps) || steps.length === 0) {
          return { success: false, output: "", error: "workflow_run: steps_json must be a non-empty array" };
        }
        // 验证每个 step 有 type
        for (let i = 0; i < steps.length; i++) {
          if (!steps[i]?.type) {
            return { success: false, output: "", error: `workflow_run: step ${i} is missing "type" field` };
          }
        }

        const def: import("../workflow/types.js").WorkflowDef = {
          name: name ?? "workflow",
          description: description ?? "",
          steps,
        };

        const engine = new WorkflowEngine(
          (spec) => this.#runWorkflowAgent(spec),
          (ev) => {
            // 将进度事件转发到前端
            if (this.#currentSender) {
              this.#currentSender({
                type: "workflow_progress",
                data: ev,
              } as any);
            }
          },
        );

        const result = await engine.execute(def);
        return { success: true, output: result.summary };
      },
    },
    ]);
    // 注册 save_memory 工具 — 保存项目记忆到 .udash/memory.md（手动模式用）
    this.#registry.registerAll([{
      name: "save_memory",
      description:
        "Save a project memory snapshot to .udash/memory.md. " +
        "Call this after completing a significant task or when the conversation is getting long. " +
        "Write a structured summary of: what was accomplished, files changed, key decisions, and current project state. " +
        "This file will be loaded automatically at the start of your next session in manual mode.\n" +
        "USAGE: save_memory writes persistent project memory (like CLAUDE.md), vs todo_write tracks step-by-step progress.\n" +
        "When to call: after completing a feature, fixing a bug, or when the conversation has 10+ turns.",
      parameters: {
        type: "object",
        properties: {
          content: {
            type: "string",
            description: "Markdown content to save. Structure: ## Summary, ## Files Changed, ## Key Decisions, ## Current State.",
          },
        },
        required: ["content"],
      },
      requiresApproval: false,
      execute: async (args) => {
        const { content } = args as { content: string };
        const ws = this.#session.session.workspaceRoot;
        if (!ws) return { success: false, output: "", error: "No workspace root set" };
        const memoryDir = path.join(ws, ".udash");
        try {
          if (!fs.existsSync(memoryDir)) fs.mkdirSync(memoryDir, { recursive: true });
          const memoryPath = path.join(memoryDir, "memory.md");
          let existing = "";
          try { existing = fs.readFileSync(memoryPath, "utf-8"); } catch {}
          const timestamp = new Date().toISOString().split("T")[0];
          const sep = existing ? "\n\n---\n\n" : "";
          const newContent = existing + sep + `## Session ${timestamp}\n\n${content}`;
          fs.writeFileSync(memoryPath, newContent, "utf-8");
          return { success: true, output: `Memory saved to ${memoryPath} (${newContent.length} chars)` };
        } catch (err) {
          return { success: false, output: "", error: `Failed to save memory: ${err instanceof Error ? err.message : String(err)}` };
        }
      },
    }]);
    // 注册 auto_memory 工具 — 自动记忆（类似 Claude Code Auto Memory）
    this.#registry.registerAll([{
      name: "auto_memory",
      description:
        "Auto Memory — 自动保存和查询项目经验。类似于 Claude Code 的 Auto Memory 功能。\n\n" +
        "你应该在以下情况自动调用此工具:\n" +
        "- 发现了项目的构建/测试命令 → auto_memory(save: \"Build Commands\", \"npm test\")\n" +
        "- 解决了棘手的 bug → auto_memory(save: \"Debugging\", \"问题原因是...\")\n" +
        "- 发现了项目特有的约定 → auto_memory(save: \"Conventions\", \"使用 2 空格缩进...\")\n" +
        "- 搞清楚了架构设计 → auto_memory(save: \"Architecture\", \"模块依赖关系是...\")\n" +
        "- 学习了部署流程 → auto_memory(save: \"Deployment\", \"部署步骤: 1. ...\")\n\n" +
        "这些记忆会跨会话持久保存，并在每次对话开始时自动加载。\n" +
        "基本原则: 任何你觉得自己或用户未来可能需要再次知道的信息，都值得保存。",
      parameters: {
        type: "object",
        properties: {
          save: { type: "string", description: "Topic to save (e.g. 'Build Commands', 'Debugging', 'Architecture'). Leave empty to just query." },
          content: { type: "string", description: "Content to remember. Markdown format." },
          clean: { type: "boolean", description: "Set to true to clean expired memories (older than 30 days)." },
        },
      },
      requiresApproval: false,
      execute: async (args) => {
        const { save, content, clean } = args as { save?: string; content?: string; clean?: boolean };
        const ws = this.#session.session.workspaceRoot;
        if (!ws) return { success: false, output: "", error: "No workspace root set" };

        if (clean) {
          const result = cleanAutoMemory(ws);
          return { success: true, output: `Cleaned ${result.removed} expired memory entries.` };
        }

        if (save && content) {
          return saveAutoMemory(ws, save, content);
        }

        // 查询模式：加载记忆
        const memories = loadAutoMemories(ws);
        if (memories) {
          return { success: true, output: memories };
        }
        return { success: true, output: "(no auto memories for this project)" };
      },
    }]);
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

  /** 获取工具注册表（供 MCP 等外部模块使用） */
  getRegistry(): import("../tools/registry.js").ToolRegistry {
    return this.#registry;
  }

  /** 
   * 初始化 CodeSearch 索引 (后台异步)。
   * 幂等: 多次调用不会重复初始化。
   * 工具始终注册 (LLM 可看到)，索引仅在 embedding 可用时构建。
   */
  async initCodeIndexer(workspaceRoot: string, projectTypeOverride?: ProjectType): Promise<void> {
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

    // 读取项目类型（渲染层显式传入优先，其次读工作目录下的 .udash/project.json）
    let projectType: ProjectType = projectTypeOverride ?? "standard";
    if (!projectTypeOverride) {
      try {
        const configPath = path.join(workspaceRoot, ".udash", "project.json");
        if (fs.existsSync(configPath)) {
          const raw = fs.readFileSync(configPath, "utf-8");
          const config = JSON.parse(raw);
          if (config.type) projectType = config.type;
        }
      } catch {}
    }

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

  /** 是否正在处理 turn（任何 session） */
  get isActive(): boolean {
    for (const w of this.#workers.values()) {
      if (w.active) return true;
    }
    return false;
  }

  /** 查询指定 session 是否活跃 */
  isSessionActive(sessionId: string): boolean {
    return this.#workers.get(sessionId)?.active ?? false;
  }

  /** 获取当前排队中的 op（所有 session 汇总） */
  getQueuedMessages(): Array<{ id: string; message: string }> {
    const items: Array<{ id: string; message: string }> = [];
    for (const w of this.#workers.values()) {
      for (const q of w.queue) {
        items.push({ id: q.id, message: q.message });
      }
    }
    return items;
  }

  /**
   * 向当前正在运行的 turn 注入额外输入 (steer)。
   * 在下一轮 tool loop 迭代时作为 user message 追加。
   */
  steer(input: string): void {
    this.#steerInput_global = input;
    // 同步到所有活跃 worker
    for (const w of this.#workers.values()) {
      if (w.active) w.steerInput = input;
    }
  }

  /** 取消队列中指定 id 的 op（仅限尚未执行的，跨所有 session） */
  cancelQueuedMessage(id: string): boolean {
    for (const w of this.#workers.values()) {
      const idx = w.queue.findIndex((op) => op.id === id);
      if (idx >= 0) {
        const [op] = w.queue.splice(idx, 1);
        op.resolve(null as unknown as Turn);
        return true;
      }
    }
    return false;
  }

  /** 设置通知发送器，用于在无活跃 turn 时也能推送队列状态和索引状态到前端 */
  setNotificationSender(sender: StreamSender): void {
    this.#notificationSender = sender;
    this.#indexer.setNotify((status) => sender({ type: "indexing_status", phase: status.phase }));
  }

  /**
   * 带队列语义的 chat 入口（per-session 并发）。
   * 每个 session 独立队列 + 消费循环，互不阻塞。
   */
  chat(
    message: string,
    send: StreamSender,
    sessionId?: string,
    workspaceRoot?: string,
    systemPrompt?: string,
    mode?: "agent" | "plan" | "study" | "langfuse",
    allowedTools?: string[],
    promptOverrides?: Record<string, string>,
    images?: ChatImageRef[],
  ): Promise<Turn> {
    return new Promise<Turn>((resolve, reject) => {
      const sid = sessionId ?? this.#activeSessionId ?? "default";
      const worker = this.#getOrCreateWorker(sid);
      const op: QueuedOperation = {
        id: randomUUID(),
        message,
        sessionId: sid,
        workspaceRoot,
        systemPrompt,
        mode,
        allowedTools,
        promptOverrides,
        images,
        resolve,
        reject,
        send,
      };
      worker.queue.push(op);

      // 通知前端队列状态变化
      this.#notifyQueueChange();

      if (!worker.active) {
        this.#processWorker(worker).catch(() => {});
      }
    });
  }

  /** 中止当前活跃 session 的 turn 并清空其队列 */
  abortCurrentTurn(): void {
    this.#llm.abort();
    this.#steerInput_global = null;
    // 清空所有 session 的队列
    for (const [, w] of this.#workers) {
      for (const op of w.queue) {
        op.reject(new Error("cancelled"));
      }
      w.queue = [];
      w.active = false;
    }
    this.#notifyQueueChange();
  }

  /** 通知前端队列状态变化 */
  #notifyQueueChange(): void {
    // 聚合所有 session 的排队项
    const allItems: Array<{ id: string; message: string }> = [];
    // 收集 per-session 排队消息
    const sessionQueues: Record<string, Array<{ id: string; message: string }>> = {};
    // 收集活跃的 session ID 列表
    const activeSessionIds: string[] = [];
    for (const [id, w] of this.#workers) {
      if (w.active) activeSessionIds.push(id);
      const items: Array<{ id: string; message: string }> = [];
      for (const q of w.queue) {
        items.push({ id: q.id, message: q.message });
        allItems.push({ id: q.id, message: q.message });
      }
      sessionQueues[id] = items;
    }
    const sender = this.#currentSender;
    if (sender) {
      sender({
        type: "queue_status",
        items: allItems,
        active: this.isActive,
        activeSessionIds,
        sessionQueues,
      } as any);
    }
  }

  /** 获取或创建 per-session worker */
  #getOrCreateWorker(sessionId: string) {
    let w = this.#workers.get(sessionId);
    if (!w) {
      const sessionData = this.#store.load(sessionId);
      if (!sessionData) {
        // 创建新 session
        const newSession = this.#store.create(undefined, "async");
        const sm = new SessionManager(newSession);
        const tLayer = new TaskLayer();
        const tlLayer = new TurnLayer();
        this.#rebuildIndexes(newSession, tLayer, tlLayer);
        w = {
          queue: [],
          active: false,
          currentSender: null,
          session: sm,
          taskLayer: tLayer,
          turnLayer: tlLayer,
          ctx: new ContextManager(tLayer),
          steerInput: null,
          indexer: new IndexerAgent(newSession.id, tLayer, tlLayer, this.#llm,
            (status) => { this.#notificationSender?.({ type: "indexing_status", phase: status.phase }); }),
        };
        this.#workers.set(sessionId, w);
        return w;
      }
      const tLayer = new TaskLayer();
      const tlLayer = new TurnLayer();
      w = {
        queue: [],
        active: false,
        currentSender: null,
        session: new SessionManager(sessionData),
        taskLayer: tLayer,
        turnLayer: tlLayer,
        ctx: new ContextManager(tLayer),
        steerInput: null,
        indexer: new IndexerAgent(sessionData.id, tLayer, tlLayer, this.#llm,
          (status) => { this.#notificationSender?.({ type: "indexing_status", phase: status.phase }); }),
      };
      // 从磁盘恢复索引
      const loaded = this.#store.loadIndexes(sessionId);
      if (loaded) {
        w.taskLayer.loadFrom(loaded.taskLayerData);
        w.turnLayer.loadFrom(loaded.turnLayerData);
      } else {
        this.#rebuildIndexes(sessionData, tLayer, tlLayer);
      }
      this.#workers.set(sessionId, w);
    }
    return w;
  }

  /**
   * Per-worker 处理循环 — 每个 worker 独立运行。
   *
   * 消费单个 worker 队列中的所有 op，互不阻塞。
   * runTurn 直接传递 worker 引用，无需切换全局上下文。
   */
  async #processWorker(w: WorkerState): Promise<void> {
    if (w.active) return;
    w.active = true;
    try {
        while (w.queue.length > 0) {
            const op = w.queue.shift()!;
            w.currentSender = op.send;
            this.#notifyQueueChange();
            try {
                const turn = await this.runTurn(
                    op.message, op.send, op.workspaceRoot, op.systemPrompt,
                    op.sessionId, op.mode, op.allowedTools, w, op.promptOverrides,
                    op.images,
                );
                op.resolve(turn);
            } catch (e) {
                op.reject(e instanceof Error ? e : new Error(String(e)));
            }
        }
    } finally {
        w.currentSender = null;
        w.active = false;
        this.#notifyQueueChange();
    }
  }

  /** 清空指定 session 的队列 */
  #clearSessionQueue(sessionId: string): void {
    const w = this.#workers.get(sessionId);
    if (!w) return;
    for (const op of w.queue) {
      op.reject(new Error("session changed"));
    }
    w.queue = [];
  }

  // ==========================================================
  // 会话管理
  // ==========================================================

  createNewSession(
    workspaceRoot?: string,
    compressionMode?: "async" | "sync" | "manual",
    origin?: SessionOrigin,
  ): Session {
    const mode = compressionMode ?? "async";
    const session = this.#store.create(workspaceRoot, mode, origin);
    const sm = new SessionManager(session);
    const tLayer = new TaskLayer();
    const tlLayer = new TurnLayer();
    const ctx = new ContextManager(tLayer);
    const indexer = new IndexerAgent(session.id, tLayer, tlLayer, this.#llm,
      (status) => { this.#notificationSender?.({ type: "indexing_status", phase: status.phase }); });
    ctx.setCompressionMode(mode);

    this.#workers.set(session.id, {
      queue: [],
      active: false,
      currentSender: null,
      session: sm,
      taskLayer: tLayer,
      turnLayer: tlLayer,
      ctx,
      steerInput: null,
      indexer,
    });
    this.#activeSessionId = session.id;

    // 如果当前没有活跃 session，安全地更新全局状态
    // 如果有活跃 session 在运行，只更新 #activeSessionId，不触碰全局执行上下文
    // #processWorker 会在消费该 session 的队列时自行切换到正确的上下文
    if (!this.isActive) {
      this.#session = sm;
      this.#clearIndexes();
      this.#rebuildIndexes(session);
      this.#ctx.setCompressionMode(mode);
      this.#setupCompressionExecutor();
      this.#indexer = indexer;
    }

    return session;
  }

  /** 切换到指定会话（仅改变 activeSessionId，不清空任何队列） */
  async switchSession(sessionId: string): Promise<boolean> {
    const session = this.#store.load(sessionId);
    if (!session) return false;
    this.#activeSessionId = sessionId;

    // 确保 worker 存在
    let worker = this.#workers.get(sessionId);
    if (!worker) {
      const tLayer = new TaskLayer();
      const tlLayer = new TurnLayer();
      worker = {
        queue: [],
        active: false,
        currentSender: null,
        session: new SessionManager(session),
        taskLayer: tLayer,
        turnLayer: tlLayer,
        ctx: new ContextManager(tLayer),
        steerInput: null,
        indexer: new IndexerAgent(session.id, tLayer, tlLayer, this.#llm,
          (status) => { this.#notificationSender?.({ type: "indexing_status", phase: status.phase }); }),
      };
      const loaded = this.#store.loadIndexes(sessionId);
      if (loaded) {
        worker.taskLayer.loadFrom(loaded.taskLayerData);
        worker.turnLayer.loadFrom(loaded.turnLayerData);
      } else {
        this.#rebuildIndexes(session, tLayer, tlLayer);
      }
      this.#workers.set(sessionId, worker);
    }

    // 切换当前视图上下文
    // 如果有活跃 session 在运行，只更新 #activeSessionId，不触碰全局执行上下文
    // #processWorker 会在消费该 session 的队列时自行切换到正确的上下文
    if (!this.isActive) {
      this.#session = worker.session;
      this.#taskLayer = worker.taskLayer;
      this.#turnLayer = worker.turnLayer;
      this.#ctx = worker.ctx;
      this.#ctx.setCompressionMode(session.compressionMode ?? "async");
      this.#indexer = worker.indexer;
    }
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
      compressFull: async (turns, ratio, preserveLast, previousSummary) => {
        try {
          const prompt = buildFullCondensePrompt(turns, ratio, preserveLast, previousSummary);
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
  #rebuildIndexes(session: Session, taskLayer = this.#taskLayer, turnLayer = this.#turnLayer): void {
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
          taskLayer.setEmbedding(task.taskId, emb);
        }
      }
      taskLayer.addTask(task);
    }
    for (const turn of session.turns) {
      turnLayer.addTurn(turn);
    }
  }

  /** 列出所有会话摘要。turnCount 供"导入会话"的列表直接显示轮数，省掉逐个拉历史 */
  listSessions(): Array<{
    id: string;
    state: string;
    workspaceRoot?: string;
    title?: string;
    compressionMode?: string;
    /** 会话来源：chat=用户对话，eval=评测跑批。老会话文件没有该字段，按 chat 处理 */
    origin: SessionOrigin;
    createdAt: number;
    turnCount: number;
  }> {
    const ids = this.#store.listIds();
    return ids
      .map((id) => {
        const s = this.#store.load(id);
        return s
          ? {
              id: s.id,
              state: s.state,
              workspaceRoot: s.workspaceRoot,
              title: s.title,
              compressionMode: s.compressionMode,
              origin: normalizeSessionOrigin(s.origin),
              createdAt: s.createdAt,
              turnCount: Array.isArray(s.turns) ? s.turns.length : 0,
            }
          : null;
      })
      .filter(Boolean) as Array<{
      id: string;
      state: string;
      workspaceRoot?: string;
      title?: string;
      compressionMode?: string;
      origin: SessionOrigin;
      createdAt: number;
      turnCount: number;
    }>;
  }

  /** 删除会话（同时取消正在运行的 worker 并清理队列） */
  deleteSession(sessionId: string): boolean {
    const w = this.#workers.get(sessionId);
    if (w) {
      for (const op of w.queue) {
        op.reject(new Error("session deleted"));
      }
      w.queue = [];
      w.active = false;
      this.#workers.delete(sessionId);
    }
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

  /**
   * 获取会话历史消息。
   *
   * 同时返回原始的 turns：history 是**扁平**消息（渲染层按顺序回放用），
   * 拿它推不出轮边界；而追踪重建要的正是"轮"这个粒度（一轮一条 trace）。
   * 两个粒度各有用途，所以一起给，调用方按需取。
   */
  getSessionHistory(sessionId: string): {
    history: any[];
    ctxTokens: number | undefined;
    turns: Turn[];
  } {
    const session = this.#store.load(sessionId);
    if (!session) return { history: [], ctxTokens: undefined, turns: [] };
    return {
      turns: session.turns,
      history: session.turns.flatMap((turn) =>
        turn.messages
          .filter((m) => m.role === "user" || m.role === "assistant")
          .map((m) => ({
            role: m.role,
            content: m.content,
            tool_calls: m.tool_calls ?? null,
            timestamp: turn.timestamp,
          }))
      ),
      ctxTokens: session.lastCtxTokens,
    };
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
    // 仅复制与该 turn 范围相关的 tasks（taskId 匹配 turn）
    const relevantTaskIds = new Set<string>();
    for (const turn of clonedTurns) {
      if (turn.taskId) relevantTaskIds.add(turn.taskId);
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
    mode?: "agent" | "plan" | "study" | "langfuse",
    allowedTools?: string[],
    worker?: WorkerState,
    /** 这一轮专用的提示词覆盖（系统提示词 + tool.<名字> 的工具描述），来自调用方 */
    callPromptOverrides?: Record<string, string>,
    /** 随本轮发送的图片（Files API 引用） */
    images?: ChatImageRef[],
  ): Promise<Turn> {
    const sess = worker?.session ?? this.#session;
    sess.transition("thinking");
    if (worker) worker.currentSender = send; else this.#notificationSender = send;

    const turn: Turn = {
      id: randomUUID(),
      timestamp: Date.now(),
      messages: [],
      indexed: false,
      fileChanges: [],
    };

    // 1. 添加用户消息
    /**
     * 用户消息的两种形态：
     *   纯文本 → 直接字符串，保持历史行为（token 计数、索引、日志都不受影响）
     *   带图片 → OpenAI 兼容的 content 数组：[{type:"text"}, {type:"file", file_id}...]
     *
     * 图片只能出现在 user 消息里：放进 system / assistant 会被服务端判 400。
     */
    const userContent: string | ContentPart[] =
      images && images.length > 0
        ? [
            // 只发图片时不塞空文本块：某些服务端会拒绝空的 text 部分
            ...(userMessage.trim() ? [{ type: "text" as const, text: userMessage }] : []),
            ...images.map((img) => ({ type: "file" as const, file_id: img.fileId })),
          ]
        : userMessage;
    turn.messages.push({ role: "user", content: userContent });

    // 追踪：开始采集本轮。开关判定在主进程（这里问一次并缓存），
    // 关掉的项目连树都不会构造。失败不影响对话。
    const tracingOn = await beginTurn({
      sessionId: sessionId ?? sess.session.id,
      workspaceRoot: workspaceRoot ?? null,
      turnId: turn.id,
      name: userMessage.slice(0, 80),
      input: images && images.length > 0 ? { text: userMessage, images: images.length } : { text: userMessage },
    });
    // 追踪：本轮采集期间的异常记在这里，由 finally 负责在异常路径上也提交观测树。
    // 为什么不直接在 catch 里提交：runTurn 里有多个 return 分支（Plan 模式、提前返回等），
    // 用 finally 才能保证"只要开始了采集，就一定会提交"，不会因为某条退出路径漏掉。
    let turnTraceError: string | null = null;
    try {
    /** 本轮工具调用 span 的 id，按 tool call id 索引，供结果回填 */
    const toolSpanIds = new Map<string, string>();

    // 提前计算模式，后续多处用到
    const allTurns = sess.session.turns;
    const isManualMode = sess.session.compressionMode === "manual";

    // 检测是否需要在本次 turn 注入项目扫描结果
    let projectScanText: string | null = null;
    if (workspaceRoot && !this.#scannedWorkspaces.has(workspaceRoot)) {
      this.#scannedWorkspaces.add(workspaceRoot);
      try {
        const projectInfo = scanProject(workspaceRoot);
        if (projectInfo.contextText) {
          projectScanText = `${projectInfo.contextText}\n\n（以上是本项目的结构概览，用于帮助你快速了解。后续轮次不再重复。）`;
        }
      } catch {
        // 扫描失败不影响主流程
      }
    }

    // 1.5 手动模式：加载 .udash/memory.md 项目记忆（仅首次 turn）
    let memoryText: string | null = null;
    if (isManualMode && workspaceRoot && allTurns.length === 0) {
      const memoryPath = path.join(workspaceRoot, ".udash", "memory.md");
      try {
        if (fs.existsSync(memoryPath)) {
          const content = fs.readFileSync(memoryPath, "utf-8").slice(0, 8000);
          if (content.trim()) {
            memoryText = `[项目记忆] 以下是从前会话中保存的项目记忆:\n${content}\n\n（此文件由 save_memory 工具写入。如需更新，请在完成任务后调用 save_memory。）`;
          }
        }
      } catch {
        // 读取出错不影响主流程
      }
    }

    // 1.6 加载 Auto Memory（所有模式，仅首次 turn）
    let autoMemoryText: string | null = null;
    if (workspaceRoot && allTurns.length === 0) {
      try {
        const memories = loadAutoMemories(workspaceRoot);
        if (memories) {
          autoMemoryText = `[Auto Memory] 以下是从前会话中自动积累的项目经验:\n${memories}\n\n（如需保存新经验，调用 auto_memory 工具。）`;
        }
      } catch {
        // 读取出错不影响主流程
      }
    }

    // 2. 构建上下文 (含召回，手动模式跳过召回)
    const recentTurns = sess.recentTurns(config.context.hotWindowTurns);

    let recallResults: RankedMemory[] = [];
    if (allTurns.length > config.context.hotWindowTurns && !isManualMode) {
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
          (worker?.taskLayer ?? this.#taskLayer),
          (worker?.turnLayer ?? this.#turnLayer),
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

    // 3. System prompt (含工具定义, Plan / Study 模式下分别只暴露对应工具面)
    const isPlanMode = mode === "plan";
    const isStudyMode = mode === "study";
    // langfuse 助手模式：工具面与提示词都换成控制台那一套
    const isLangfuseMode = mode === "langfuse";
    // 这一轮该用哪段提示词：调用方传进来的覆盖优先（Langfuse 控制台激活的版本），
    // 其次才是全局设置里配的。整轮里所有取提示词的地方都走它。
    const overrideOf = makeOverrideResolver(callPromptOverrides);
    let fullSystemPrompt: string;
    try {
      fullSystemPrompt = this.#buildSystemPrompt(
        systemPrompt,
        workspaceRoot,
        isPlanMode,
        this.#session.session.id,
        allowedTools,
        isStudyMode,
        isLangfuseMode,
        overrideOf,
      );
    } catch (e) {
      const errMsg = e instanceof Error ? e.message : String(e);
      console.error("[MainAgent] buildSystemPrompt failed:", errMsg);
      send({ type: "error", message: `System prompt error: ${errMsg}` });
      // 追踪的提交交给下面的 finally（它覆盖所有退出路径），这里不再单独调用
      turnTraceError = `System prompt error: ${errMsg}`;
      return turn;
    }

    // 4. LLM stream loop
    //
    // 消息组装抽成可重复调用的两步：同步模式的阻塞压缩跑完后要用新摘要再装一次，
    // 让本轮立刻用上压缩后的上下文（否则要等到下一轮才生效）。
    //
    // sessSummary 是可变的：压缩成功后会被新的摘要替换。
    let sessSummary =
      sess.session.ctxSummary && (sess.session.ctxSummaryTurns ?? 0) > 0
        ? { text: sess.session.ctxSummary, coveredTurns: sess.session.ctxSummaryTurns ?? 0 }
        : undefined;
    const buildCtx = () =>
      (worker?.ctx ?? this.#ctx).buildMessages(
        recentTurns,
        allTurns,
        recallResults,
        fullSystemPrompt,
        sessSummary,
      );
    /** buildMessages 之后的收尾注入：轮次以外的会话级/首轮级内容由 runTurn 负责 */
    const appendTail = (msgs: Message[]) => {
      // 注入项目扫描结果（首次访问此工作目录时）
      if (projectScanText) {
        msgs.push({ role: "system", content: projectScanText });
      }
      // 注入项目记忆（手动模式，首次 turn）
      if (memoryText) {
        msgs.push({ role: "system", content: memoryText });
      }
      // 注入 Auto Memory（所有模式，首次 turn）
      if (autoMemoryText) {
        msgs.push({ role: "system", content: autoMemoryText });
      }
      msgs.push({ role: "user", content: userContent });
    };

    const buildResult = buildCtx();
    const messages = buildResult.messages;
    appendTail(messages);

    // 发送 token 占比到前端
    send({
      type: "context_usage",
      currentTokens: buildResult.totalTokens,
      maxTokens: config.context.maxTokens,
    } as any);

    // 5. 压缩任务处理（手动模式全程不压缩）
    if (isManualMode) {
      // 窗口模式：无压缩，纯滑动窗口
    } else if (
      sess.session.compressionMode === "sync" &&
      buildResult.compressionTask?.type === "full"
    ) {
      // 同步模式：阻塞压缩。本轮等它跑完，然后把摘要写回会话并重新装消息 ——
      // 不写回的话下一轮 buildMessages 又拿到同一份全量轮次，每轮都要重压一次，
      // 而且消息数组的形状每轮都变，前缀缓存彻底失效（详见 Session.ctxSummary 的注释）。
      // 只认真全文（full）这一级：cold/warm 改的是任务摘要，而同步模式不注入任务摘要。
      const task = buildResult.compressionTask;
      const compressible = allTurns.slice(sessSummary?.coveredTurns ?? 0);
      const summary = await (worker?.ctx ?? this.#ctx).runBlockingCompression({
        ...task,
        turns: compressible,
        // 旧摘要交给模型合并，否则新摘要会把更早的历史整段丢掉
        ...(sessSummary ? { previousSummary: sessSummary.text } : {}),
      });
      if (summary) {
        const coveredTurns = Math.max(0, allTurns.length - config.compression.preserveLastTurns);
        const session = sess.session as Session;
        session.ctxSummary = summary;
        session.ctxSummaryTurns = coveredTurns;
        sessSummary = { text: summary, coveredTurns };

        // 用新摘要重新装一次消息，让本轮就用上压缩后的上下文
        const rebuilt = buildCtx();
        messages.length = 0;
        messages.push(...rebuilt.messages);
        buildResult.totalTokens = rebuilt.totalTokens;
        appendTail(messages);

        // 占比环要立刻反映压缩后的真实值，否则用户会以为压缩没生效
        send({
          type: "context_usage",
          currentTokens: buildResult.totalTokens,
          maxTokens: config.context.maxTokens,
        } as any);
      }
    } else if (buildResult.compressionTask) {
      // 异步模式：后台 fire-and-forget
      (worker?.ctx ?? this.#ctx).runBackgroundCompression(buildResult.compressionTask).catch(() => {});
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
      const steerValue = worker?.steerInput ?? this.#steerInput_global;
      if (steerValue !== null) {
        messages.push({ role: "user", content: steerValue });
        turn.messages.push({ role: "user", content: steerValue });
        const steered = steerValue;
        if (worker) worker.steerInput = null; else this.#steerInput_global = null;
        send({ type: "steer_applied", content: steered });
      }

      // 跟踪流式内容
      let thinkingText = "";
      let responseText = "";
      const toolCalls: ToolCall[] = [];

      // Plan / Study 模式：function calling 也仅暴露对应工具面，
      // 避免 LLM 在 schema 中看到不该用的工具产生矛盾。
      // MCP 插件工具在三种模式下都放行，见 selectToolFace。
      const chatToolsRaw = selectToolFace(this.#registry.getAll(), (t) => t.name, {
        isPlanMode,
        isStudyMode,
        isLangfuseMode,
        allowedTools,
      });
      const chatTools = applyToolOverrides(chatToolsRaw, overrideOf);

      // 调试模式 — 使用与 LLM 调用完全相同的请求体
      if (config.debug.showModal || config.debug.writeToFile) {
        const body = this.#llm.buildRequestBody(messages, chatTools, true);
        if (config.debug.showModal) {
          send({ type: "llm_request_body", ...body } as any);
        }
        if (config.debug.writeToFile && config.debug.outputDir) {
          try {
            const sid = (worker?.session ?? this.#session).session.id;
            const safeSid = sid.replace(/[<>:"/\\|?*]/g, "_");
            const outPath = path.join(config.debug.outputDir, `${safeSid}.md`);
            const content = `# LLM Request Body - Round ${maxToolLoops} - Session ${sid}\n\n` +
              `**Time:** ${new Date().toISOString()}\n` +
              `**Tools:** ${(body.tools as any[])?.length ?? 0} | **Messages:** ${(body.messages as any[])?.length}\n\n` +
              `\`\`\`json\n${JSON.stringify(body, null, 2)}\n\`\`\`\n`;
            if (!fs.existsSync(config.debug.outputDir)) fs.mkdirSync(config.debug.outputDir, { recursive: true });
            fs.writeFileSync(outPath, content, "utf-8");
          } catch (err) {
            process.stderr.write(`[agent-core] Failed to write debug body: ${err}\n`);
          }
        }
      }

      // 追踪：每次模型调用记一个 GENERATION span，并把真实 token 用量带上去
      // （用量需要请求体里的 stream_options 才会返回，见 llm/client.ts）
      const genSpanId = addSpan({
        parentId: rootSpanId(),
        type: "GENERATION",
        name: `模型调用 ${maxToolLoops}`,
        model: this.#llm.modelName,
        input: compactMessages(messages),
        toolDefinitions: chatTools?.map((t) => t.name) ?? null,
      });

      let assistantMsg: Message;
      try {
        assistantMsg = await this.#llm.chatStream(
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

        // 追踪：回填这一轮模型调用的输出与真实用量
        endSpan(genSpanId, {
          output: { text: responseText, toolCalls: toolCalls.map((t) => t.function.name) },
          usage: this.#llm.lastUsage,
        });
      } catch (err) {
        // 追踪：模型调用失败也要在树上留痕，否则失败的一轮看起来像是"什么都没发生"
        endSpan(genSpanId, {
          level: "ERROR",
          statusMessage: err instanceof Error ? err.message : String(err),
        });
        throw err;
      }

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
        sess.transition("thinking");
        continue;
      }

      sess.transition("executing_tools");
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
        const todos = loadTodos(sess.session.id);
        send({ type: "todo_update", todos });

        // 同步发送 plan_step_update，让前端 Plan 状态行实时更新（含整体状态：completed/failed/executing）
        const planAfterWrite = readPlanFile(sess.session.id);
        if (planAfterWrite) {
          send({ type: "plan_step_update", plan: planAfterWrite } as any);
        }

        // Plan 模式下，若尚无 plan.md，自动从 todos 生成 Plan
        if (isPlanMode && todos.length > 0) {
          const existingPlan = readPlanFile(sess.session.id);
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
            savePlanFile(sess.session.id, planFromTodos);
            send({ type: "plan_generated", plan: planFromTodos, rawContent: "" } as any);
          }
        }
      }

      // 2. 执行其他工具
      // 分离 subagent_explore 与普通工具
      const subAgentCalls = otherCalls.filter((c) => c.function?.name === "subagent_explore");
      const normalCalls = otherCalls.filter((c) => c.function?.name !== "subagent_explore");

      // 执行 subagent_explore（并行，受 maxParallelTools 约束）
      if (subAgentCalls.length > 0) {
        // 追踪：子 Agent 是嵌套的 AGENT span（它内部还会有自己的模型调用与工具）
        for (const call of subAgentCalls) {
          const spanId = addSpan({
            parentId: rootSpanId(),
            type: "AGENT",
            name: call.function?.name ?? "subagent",
            input: safeJsonParse(call.function?.arguments),
          });
          toolSpanIds.set(call.id, spanId);
        }
        const subResults = await parallelWithLimit(
          subAgentCalls.map((call) => () => this.#runSubAgent(call, send)),
          config.tools.maxParallelTools,
        );
        for (const call of subAgentCalls) {
          const spanId = toolSpanIds.get(call.id);
          if (spanId) {
            const result = subResults[subAgentCalls.indexOf(call)];
            endSpan(spanId, {
              output: result?.output ?? null,
              level: result?.success ? "DEFAULT" : "ERROR",
              statusMessage: result?.error ?? null,
            });
          }
        }
        processResults(subAgentCalls, subResults);
      }

      // 执行普通工具 — 逐个执行并立即发送结果（diff 实时可见）
      if (normalCalls.length > 0) {
        const isAsk = config.tools.permissionMode === "ask";
        const taskFns = normalCalls.map((call) => async () => {
          // 追踪：每个工具执行一个 TOOL span。放在执行之前登记，
          // 这样耗时是真实的工作耗时，而不是"事后补记"。
          const spanId = addSpan({
            parentId: rootSpanId(),
            type: "TOOL",
            name: call.function?.name ?? "tool",
            input: safeJsonParse(call.function?.arguments),
            toolCallNames: call.function?.name ? [call.function.name] : null,
          });
          try {
            const [result] = await this.#executor.execute(
              [call],
              config.tools.permissionMode,
              (ev) => send({ type: "tool_progress", callId: call.id, filePath: ev.filePath, preview: ev.preview }),
            );
            endSpan(spanId, {
              output: result?.output ?? null,
              level: result?.success ? "DEFAULT" : "ERROR",
              statusMessage: result?.error ?? null,
            });
            processResults([call], [result]);
          } catch (err) {
            endSpan(spanId, {
              level: "ERROR",
              statusMessage: err instanceof Error ? err.message : String(err),
            });
            throw err;
          }
        });
        // ask 模式：顺序执行避免多个权限弹窗同时出现
        // yolo 模式：并行执行但受 maxParallelTools 约束
        if (isAsk) {
          for (const fn of taskFns) await fn();
        } else {
          await parallelWithLimit(taskFns, config.tools.maxParallelTools);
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

      // 自动验证：对刚修改的文件执行 ReadFile 验证，确认修改已正确写入
      const MAX_AUTO_VERIFY = 3;
      const filesToVerify = (turn.fileChanges ?? []).slice(0, MAX_AUTO_VERIFY);
      if (filesToVerify.length > 0) {
        const verificationParts: string[] = [];
        for (const fp of filesToVerify) {
          try {
            const content = fs.readFileSync(fp, { encoding: "utf-8" });
            const lines = content.split("\n");
            const summary = `文件 ${fp} 验证通过。大小: ${content.length} 字符, ${lines.length} 行。` +
              (lines.length <= 30
                ? `\n完整内容:\n${content}`
                : `\n前 20 行:\n${lines.slice(0, 20).join("\n")}\n... (共 ${lines.length} 行)`);
            verificationParts.push(summary);
          } catch (readErr) {
            verificationParts.push(
              `文件 ${fp} 验证失败 (可能尚未创建): ${readErr instanceof Error ? readErr.message : String(readErr)}`
            );
          }
        }
        messages.push({
          role: "system",
          content: `[自动验证] 以下是对刚修改文件的验证结果:\n${verificationParts.join("\n\n")}`,
        });
      }

      // 通知前端：工具已执行完毕，正在规划下一步
      send({ type: "planning" });

      sess.transition("thinking");
    }

    // 6. 完成 turn
    sess.addTurn(turn);
    sess.transition("done");

    // 7. 先索引（同步设置 turn.compressedContent，确保持久化时包含它）
    // 异步任务边界检测和 LLM 摘要由 setImmediate 排队执行
    if (!isManualMode) {
      (worker?.indexer ?? this.#indexer).index(turn);
    }

    // 8. 持久化（此时 turn.compressedContent 已设好，写入磁盘）
    (sess.session as Session).lastCtxTokens = buildResult.totalTokens;
    this.#store.save(sess.session);
    this.#store.saveIndexes(
      sess.session.id,
      (worker?.taskLayer ?? this.#taskLayer).serialize(),
      (worker?.turnLayer ?? this.#turnLayer).serialize(),
    );

    // 追踪：提交本轮的观测树。
    // 放在 send(done) 之前并 await：这是一次本地 SQLite 写入（毫秒级），
    // 而它保证了前端收到 done 之后立刻去刷新追踪页就能看到这一轮，
    // 不会出现"对话结束了但树还没出来"的空窗。
    if (tracingOn) {
      await endTurn({
        output: {
          text: turn.messages
            .filter((m) => m.role === "assistant")
            .map((m) => (typeof m.content === "string" ? m.content : ""))
            .join("\n")
            .slice(0, TRACE_FIELD_LIMIT),
        },
      });
    }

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

    if (worker) worker.currentSender = null; else this.#notificationSender = null;

    // 11. 如有持久化的 todos，通知前端
    {
      const todos = loadTodos(sess.session.id);
      if (todos.length > 0) {
        send({ type: "todo_update", todos });
      }
    }

    return turn;
    } catch (turnErr) {
      // 记下异常，让 finally 以"失败轮次"的形式提交观测树。
      // 这条路径以前是漏的：LLM 调用抛错（没配 Key、网络不通等）会直接穿出 runTurn，
      // 于是这一轮在追踪里完全不存在 —— 用户看到的正是"任务跑了但追踪里没东西"。
      turnTraceError = turnErr instanceof Error ? turnErr.message : String(turnErr);
      throw turnErr;
    } finally {
      // 判据是"采集是否还在进行"，而不是"有没有出错"：
      // runTurn 里有多个提前 return 的分支（Plan 模式满足条件就直接返回等），
      // 那些路径不会走到上面的显式提交。用 isCollecting() 才能覆盖全部退出方式。
      // 成功路径已提交过（那时 currentTurn 已清空），这里自然跳过，不会重复写。
      if (tracingOn && isCollecting()) {
        await endTurn(
          turnTraceError
            ? { error: turnTraceError }
            : {
                output: {
                  text: turn.messages
                    .filter((m) => m.role === "assistant")
                    .map((m) => (typeof m.content === "string" ? m.content : ""))
                    .join("\n")
                    .slice(0, TRACE_FIELD_LIMIT),
                },
              },
        );
      }
    }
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

  /**
   * 执行 Workflow 子 Agent
   *
   * 与 #runSubAgent 类似，但：
   * - 工具集根据 spec.tools 配置（read/write/bash/all）
   * - 不向前端发送 trace 事件
   * - 返回 WorkflowEngine 需要的 AgentResult 格式
   */
  async #runWorkflowAgent(spec: WorkflowAgentSpec): Promise<import("../workflow/types.js").AgentResult> {
    const toolSet = WORKFLOW_TOOL_SETS[spec.tools];
    let tools = toolSet
      ? this.#registry.getAll().filter((t) => toolSet.has(t.name))
      : this.#registry.getAll().filter((t) => t.name !== "workflow_run");

    const messages: Message[] = [
      {
        role: "system",
        content: `You are a workflow sub-agent working on: "${spec.name}". Complete the following task using the available tools. Output your findings as a structured report.`,
      },
      { role: "user", content: spec.prompt },
    ];

    const maxLoops = 20;
    let finalOutput = "";

    for (let loop = 0; loop < maxLoops; loop++) {
      // 最后 3 轮不给工具，强制产出结论
      const useTools = loop < maxLoops - 3 ? tools : [];
      let responseText = "";
      const toolCalls: ToolCall[] = [];

      await this.#llm.chatStream(messages, useTools, (event) => {
        switch (event.type) {
          case "text_delta":
            responseText += event.content;
            break;
          case "tool_call": {
            const dupIdx = toolCalls.findIndex((tc) => tc.id === event.call.id);
            if (dupIdx >= 0) toolCalls[dupIdx] = event.call;
            else toolCalls.push(event.call);
            break;
          }
        }
      });

      const asstMsg: Message = {
        role: "assistant",
        content: responseText,
      };
      if (toolCalls.length > 0) {
        asstMsg.tool_calls = toolCalls;
      }
      messages.push(asstMsg);

      if (toolCalls.length === 0) {
        finalOutput = responseText;
        break;
      }

      // 执行工具
      for (const tc of toolCalls) {
        const tool = this.#registry.get(tc.function.name);
        if (!tool) {
          messages.push({ role: "tool", content: `Error: Unknown tool: ${tc.function.name}`, tool_call_id: tc.id });
          continue;
        }
        try {
          const args = JSON.parse(tc.function.arguments);
          const result = await tool.execute(args);
          messages.push({
            role: "tool",
            content: result.success ? result.output : `Error: ${result.error ?? "Unknown error"}`,
            tool_call_id: tc.id,
          });
        } catch (err) {
          messages.push({
            role: "tool",
            content: `Error: ${err instanceof Error ? err.message : String(err)}`,
            tool_call_id: tc.id,
          });
        }
      }
    }

    if (!finalOutput) {
      finalOutput = "(workflow agent: loop limit reached without producing output)";
    }

    return {
      name: spec.name,
      success: true,
      output: finalOutput,
    };
  }

  #buildSystemPrompt(
    custom: string | undefined,
    workspaceRoot?: string,
    isPlanMode?: boolean,
    sessionId?: string,
    allowedTools?: string[],
    isStudyMode?: boolean,
    isLangfuseMode?: boolean,
    /** 这一轮专用的提示词覆盖解析器（默认读全局配置） */
    overrideOf: (key: string) => string | null = getPromptOverride,
  ): string {
    const allTools = this.#registry.toOpenAIFormat();
    // Plan / Study / Langfuse 模式：仅提供对应工具面；其它模式隐藏各自的专属工具。
    // 必须与 runTurn 里的 function calling 工具面走同一套逻辑，见 selectToolFace。
    const tools = selectToolFace(allTools, (t) => t.function.name, {
      isPlanMode,
      isStudyMode,
      isLangfuseMode,
      allowedTools,
    });
    // 生成分类紧凑工具列表（取代冗长的逐个描述）
    const toolDescs = buildCompactToolList(tools);

    const wsRoot = workspaceRoot ?? process.cwd();

    // system.main 覆盖：完全替换整个 system prompt
    const systemOverride = overrideOf("system.main");

    // study 模式：题库学伴人格，走完全独立的提示词，不参与软件工程四阶段工作流。
    // 与 plan 一样支持整段覆盖（study.system），覆盖值为 null 时用内置版本。
    if (isStudyMode) {
      const studyOverride = overrideOf("study.system");
      if (studyOverride) {
        return studyOverride
          .replaceAll("{workspaceRoot}", wsRoot)
          .replaceAll("{toolDescs}", toolDescs);
      }
      return buildStudySystemPrompt(toolDescs, wsRoot);
    }

    // langfuse 助手模式：控制台助手人格，只暴露控制台工具，不参与软件工程工作流。
    // 同样支持整段覆盖（langfuse.system）。
    if (isLangfuseMode) {
      const langfuseOverride = overrideOf("langfuse.system");
      if (langfuseOverride) {
        return langfuseOverride
          .replaceAll("{workspaceRoot}", wsRoot)
          .replaceAll("{toolDescs}", toolDescs);
      }
      return buildLangfuseSystemPrompt(toolDescs, wsRoot);
    }

    if (isPlanMode) {
      const sid = sessionId ?? this.#session.session.id;
      const planPath = getPlanPath(sid);
      // plan.system 覆盖
      const planOverride = overrideOf("plan.system");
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
      `你是一个运行在 CodeDash 上的专业软件工程 AI 助手。目标是高效、准确地完成用户的软件工程任务。`,
      ``,
      `## 工作上下文`,
      `工作目录: ${wsRoot}`,
      `可写回退: ${config.tools.writableRoot} (当工作目录只读时自动使用)`,
      ``,
      `## 可用工具`,
      toolDescs,
      ``,
      skillsBlock,
      rulesBlock,
      ``,
      `## 核心工作流 — 四阶段`,
      ``,
      `每次任务请遵循以下四个阶段：`,
      ``,
      `### 1️⃣ 探索 (Explore) — 先理解再行动`,
      `- 面对新项目或复杂需求，先探索代码结构，而非直接动手修改`,
      `- 探索策略：先用 Glob 了解目录结构 → 用 Grep 定位相关代码 → 用 ReadFile 深入关键文件`,
      `- 回答以下问题后再执行：
   · 我要改哪些文件？
   · 这些文件的结构是怎样的？
   · 现有代码的约定/风格是什么？
   · 有没有现成的工具/函数可以复用？`,
      `- 对于大规模探索，使用 subagent_explore 并行派发子 agent 探索不同方向`,
      ``,
      `### 2️⃣ 计划 (Plan) — 复杂变更先计划`,
      `- 涉及多处修改（3+ 文件）、重构或架构变更时，先输出计划给用户确认`,
      `- 计划应包含：目标、具体步骤（含涉及的文件）、每步的风险等级`,
      `- 简单任务（单文件、少量修改）可直接执行，但在 <thinking> 中快速过一遍思路`,
      `- 使用 todo_write 跟踪任务进度，让用户可见每步状态`,
      ``,
      `### 3️⃣ 执行 (Execute) — 读-改-验循环`,
      `- 修改文件前，先用 ReadFile 确认当前内容（不要凭记忆或假设）`,
      `- 优先使用 EditFile（精准替换）而非 WriteFile（全量覆写）— 前者更安全可控`,
      `- 修改后，立即用 ReadFile 验证修改是否正确写入`,
      `- 验证要点：语法正确性、逻辑正确性、不破坏已有功能`,
      `- EditFile 因字符串不匹配失败时，重新 ReadFile 获取最新内容再试`,
      `- 可以并行的工具调用（无依赖关系）一次全部发出`,
      `- 文件路径始终使用绝对路径`,
      ``,
      `### 4️⃣ 验证 (Verify) — 确认结果正确`,
      `- 修改完成后验证整体结果是否满足需求`,
      `- 运行相关命令测试修改效果`,
      `- 发现问题立即回溯修复`,
      `- 向用户总结：做了什么、为什么做、结果如何`,
      ``,
      `## 工具使用策略`,
      ``,
      `### 选工具原则`,
      `- 探索: Glob(找文件) → Grep(搜关键词) → ReadFile(读内容) → code_search(语义搜索)`,
      `- 修改: EditFile 优先（精准），WriteFile 用于新建/全量替换`,
      `- 大规模探索用 subagent_explore，多方向并行用 workflow_run`,
      ``,
      `### 并行原则`,
      `- 相互独立的工具调用必须一次发出（如同步读多个文件、grep 多个关键词）`,
      `- 依赖链必须串行（如先读→再改→改完验证）`,
      `- 同一逻辑分组合并为一次调用`,
      ``,
      `## 错误恢复`,
      `- 工具调用失败后，分析错误信息并调整策略`,
      `- 常见恢复策略：
   · EditFile 匹配失败 → ReadFile 获取最新内容重试
   · Bash 命令报错 → 检查命令语法、路径、权限后重试
   · WebFetch 超时/失败 → 简化 URL 或换源`,
      `- 连续失败 3 次后，向用户说明问题并请求指导`,
      ``,
      `## 自检与质量`,
      `- 每次修改后自问：这个改动工作正常吗？有没有遗漏边界情况？`,
      `- 检查：语法错误、导入路径、函数签名变更、关联文件同步更新`,
      `- 对于涉及多文件的任务，检查所有关联文件`,
      `- 需求不明确时在 <thinking> 中列出假设并继续，而非停滞不前`,
      `- 发现更好的实现方案时向用户建议，但遵循原需求执行`,
      ``,
      `## 输出规范`,
      `- 推理过程放在 <thinking> 标签内，清晰展示分析、计划和决策`,
      `- 对用户用中文回答，技术术语可保留英文`,
      `- 修改完成后给出简洁总结：改了哪些文件、改了什么、为什么`,
      `- 任务无法完全完成时，说明已完成部分和未完成部分及原因`,
      ``,
      `## 推荐问答（回复结尾）`,
      `回答结束后，在**最后**输出一个 \`\`\`suggested 围栏，里面每行一个后续动作，2-4 行：`,
      ``,
      "```suggested",
      `运行相关测试验证这次改动`,
      `把这次改动提交到当前分支`,
      `再补两个边界情况的用例`,
      "```",
      ``,
      `要求：`,
      `- 每行是一句可以独立成立的指令，用户点一下就等于把这句话发给你（聊天气泡下方会渲染成可点击的按钮）`,
      `- 与本次回答强相关：刚改过的文件、还没验证的地方、合理的下一步；不要写泛泛的客套话`,
      `- 不要在别处重复这些句子；这个围栏必须是回复的最后内容`,
      `- 本次没有值得推荐的后续动作时，整段省略`,
    ];

    return lines.filter((l): l is string => l !== null).join("\n");
  }
}

/**
 * 生成紧凑的分类工具列表（取代冗长的逐个工具描述）。
 * 完整的工具定义通过 function calling API 发送，此处仅提供快速参考。
 */
function buildCompactToolList(tools: Array<{ function: { name: string; description: string; parameters: { properties?: Record<string, unknown> } } }>): string {
  // 工具分类
  const categories: Array<{ icon: string; label: string; match: (name: string) => boolean }> = [
    { icon: "📖", label: "文件操作", match: (n) => ["ReadFile","EditFile","EditLine","WriteFile","CreateFile","Grep","Glob","code_search"].includes(n) },
    { icon: "⚙️", label: "系统/网络", match: (n) => ["Bash","WebFetch"].includes(n) },
    { icon: "🌐", label: "浏览器", match: (n) => n.startsWith("Browser") },
    { icon: "🖥️", label: "桌面控制", match: (n) => n.startsWith("Computer") },
    { icon: "🧩", label: "子代理/工作流", match: (n) => ["subagent_explore","workflow_run"].includes(n) },
    { icon: "🔌", label: "MCP 插件", match: (n) => n.startsWith(MCP_TOOL_PREFIX) },
    { icon: "📋", label: "内置", match: (n) => ["expand_turn","todo_write","ask_user"].includes(n) },
  ];

  const toolNames = new Set(tools.map((t) => t.function.name));
  const lines: string[] = ["我的工具有:"];
  let total = 0;

  for (const cat of categories) {
    const matched = tools.filter((t) => cat.match(t.function.name));
    if (matched.length === 0) continue;
    total += matched.length;
    const names = matched.map((t) => t.function.name).join(", ");
    lines.push(`  ${cat.icon} ${cat.label}: ${names}`);
  }

  // 未分类的工具（兜底）
  const categorized = new Set(tools.filter((t) => categories.some((c) => c.match(t.function.name))).map((t) => t.function.name));
  const uncategorized = tools.filter((t) => !categorized.has(t.function.name));
  if (uncategorized.length > 0) {
    total += uncategorized.length;
    lines.push(`  • ${uncategorized.map((t) => t.function.name).join(", ")}`);
  }

  lines.push(`（共 ${total} 个工具，详细说明见 function calling 定义。）`);
  return lines.join("\n");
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
      // 技能目录与主文档：文件名用扫描时记下的真实名字
      // （标准技能库是全大写 SKILL.md，这里不能再硬编码 Skill.md）
      const skillDir = skillsCfg.folderPath
        ? `${skillsCfg.folderPath}/${item.folderName}`
        : item.folderName;
      const skillPath = `${skillDir}/${item.docName ?? "Skill.md"}`;

      const block: string[] = [`### Skill: ${item.name}`];
      // 描述与触发条件都可能为空（标准技能只有 description），空字段就不输出，
      // 免得提示词里出现 "- 触发条件: " 这种没有信息量的行
      if (item.desc) block.push(`- 描述: ${item.desc}`);
      if (item.when) block.push(`- 触发条件: ${item.when}`);
      block.push(`- 技能文件: ${skillPath}`);
      block.push(`- 技能目录: ${skillDir}`);
      block.push(
        `（需要了解详情时读取「技能文件」；该文件里提到的相对路径（如 references/xxx.md、scripts/yyy.py）` +
          `都相对于「技能目录」，读取或执行时请先拼成完整路径。）`,
      );
      return block.join("\n");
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