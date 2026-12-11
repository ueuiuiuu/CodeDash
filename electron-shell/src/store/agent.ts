/**
 * Agent IPC 通信层
 *
 * 封装 window.udash API，提供类型安全的 agent-core 调用。
 * 管理流式事件的状态，按时间顺序累积 blocks。
 * 队列与 steer 由 agent-core 后端统一处理。
 */
import type { ProjectType } from "./projects";

// ---- 类型定义 ----

/**
 * 对话模式。
 *   agent  — 全量工具，直接执行
 *   plan   — 只读工具，先产出计划
 *   chain  — 顺序任务队列
 *   study  — Learn 知识库的学伴模式（题库工具，独立 system prompt）
 */
/**
 * 对话模式。
 *   agent    — 全量工具，直接执行
 *   plan     — 只读工具，先产出计划
 *   chain    — 顺序任务队列
 *   study    — Learn 知识库的学伴模式（题库工具，独立 system prompt）
 *   langfuse — Langfuse 控制台的助手（只暴露控制台工具，独立 system prompt）
 *
 * langfuse 虽然也在 AgentMode 里，但**不在 MODE_ORDER 里**（见 ChatPanel）：它是控制台
 * 助手窗口专用的模式，由该窗口锁死，常规聊天切不进去 —— 换到它等于把文件读写工具全部
 * 收走，用户会莫名其妙发现 Agent 什么都干不了。
 */
export type AgentMode = "agent" | "plan" | "chain" | "study" | "langfuse";

/** 与 agent-core 对齐的 diff 结构 */
export type ToolDiff = {
  file_path: string;
  line_start: number;
  old_lines: string[];
  new_lines: string[];
  revert?: { original_content: string };
};

export type ToolCallResult = {
  success: boolean;
  output: string;
  error?: string;
  diff?: ToolDiff;
};

/** SubAgent 探索过程单步记录 */
export type SubAgentTraceEntry = {
  type: "thinking" | "tool_call" | "tool_result";
  content?: string;
  toolName?: string;
  toolArgs?: string;
  toolStatus?: "completed" | "error";
};

export type ToolCallState = {
  id: string;
  name: string;
  arguments: string;
  status: "pending" | "running" | "completed" | "error";
  result?: ToolCallResult;
  /** EditFile 写入后的实时预览（在 tool_result 到达前显示） */
  preview?: string;
  /** SubAgent 探索过程记录 */
  trace?: SubAgentTraceEntry[];
  /** SubAgent 提示词预览（前端显示用） */
  subAgentPrompt?: string;
  /** SubAgent 流式文本（实时累积） */
  streamText?: string;
};

/** 流式输出中的一个有序 block */
export type StreamBlock =
  | { type: "thinking"; content: string }
  | { type: "text"; content: string }
  | { type: "tool"; call: ToolCallState }
  /** MCP 插件启动提示：@插件 之后让用户看到「确实起来了、带几个工具」 */
  | { type: "mcp"; plugin: string; tools: string[] };

export type StreamState = {
  status: "recalling" | "thinking" | "executing" | "planning" | "awaiting_approval" | "done" | "error";
  blocks: StreamBlock[];
  done: boolean;
  error: string | null;
  pendingApproval?: { toolName: string; toolId: string; arguments: string };
};

/** 后端推送的原始事件 */
type StreamEvent = {
  type: string;
  content?: string;
  call?: { id: string; type: string; function: { name: string; arguments: string } };
  result?: { success: boolean; output: string; error?: string; diff?: ToolDiff };
  callId?: string;
  message?: string;
  items?: Array<{ id: string; message: string }>;
  active?: boolean;
  activeSessionIds?: string[];
  sessionQueues?: Record<string, Array<{ id: string; message: string }>>;
  todos?: Array<{ id: string; content: string; status: string; dependencies?: string[] }>;
  // Chain 事件
  task?: { id: string; name: string; description: string; supplement?: string; status: string };
  index?: number;
  total?: number;
  allCompleted?: boolean;
  /** mcp_started：启动的插件名与其注册的工具名 */
  plugin?: string;
  tools?: string[];
};

export type ChainTask = {
  id: string;
  name: string;
  description: string;
  supplement?: string;
  status: "pending" | "in_progress" | "completed" | "failed";
};

export type ChainState = {
  tasks: ChainTask[];
  currentIndex: number;
};

// ---- ask_user 交互式提问（选择卡片） ----

export type AgentAskOption = { id: string; label: string; description?: string };

export type AgentAskQuestion = {
  id: string;
  header: string;
  question: string;
  type: "single" | "multi" | "text";
  options: AgentAskOption[];
  allowOther: boolean;
  placeholder: string;
};

/** 主进程推来的提问卡片（agent-core 的 ask_user 工具发起） */
export type AgentAskPayload = {
  requestId: string;
  title: string;
  questions: AgentAskQuestion[];
};

export type PendingAsk = AgentAskPayload;

/** 单题作答：选择型填 selected（选项 id 数组），文本型填 text */
export type AskAnswer = { id: string; selected?: string[]; text?: string };

// ---- 队列（前端只做 UI 追踪，实际排队由后端处理） ----

export type QueuedItem = {
  id: string;
  message: string;
};

let _queuedItems: QueuedItem[] = [];
let _active = false;
let _activeSessionIds: Set<string> = new Set();
let _workspaceRoot = "";
let _queueListeners: Set<(queue: QueuedItem[]) => void> = new Set();
let _activeListeners: Set<(active: boolean) => void> = new Set();
let _steerAppliedListeners: Set<(content: string) => void> = new Set();
let _indexingListeners: Set<(phase: string) => void> = new Set();
let _codeIndexingListeners: Set<(status: { phase: string; percent: number; currentFile?: string; model?: { source: string; name: string } }) => void> = new Set();
let _planGeneratedListeners: Set<(event: any) => void> = new Set();
let _planUpdateListeners: Set<(event: any) => void> = new Set();
let _todoUpdateListeners: Set<(todos: TodoItem[]) => void> = new Set();
let _contextUsageListeners: Set<(usage: { currentTokens: number; maxTokens: number }) => void> = new Set();
let _fileChangedListeners: Set<(filePath: string) => void> = new Set();
let _chainNextListeners: Set<(event: { task: ChainTask; index: number; total: number }) => void> = new Set();
let _chainDoneListeners: Set<() => void> = new Set();
let _chainContinueListeners: Set<() => void> = new Set();
let _notificationListeners: Map<string, Set<(params: any) => void>> = new Map();

function notifyQueueChange() {
  for (const cb of _queueListeners) cb([..._queuedItems]);
}

function notifyActiveChange() {
  for (const cb of _activeListeners) cb(_active);
}

// ---- ask_user 待作答卡片 ----

let _pendingAsks: PendingAsk[] = [];
const _askListeners: Set<(asks: PendingAsk[]) => void> = new Set();
let _askIpcBound = false;

function notifyAskChange() {
  for (const cb of _askListeners) cb([..._pendingAsks]);
}

/** 订阅待作答卡片（返回取消订阅函数）；会立刻回放一次当前值 */
export function subscribeAsks(cb: (asks: PendingAsk[]) => void): () => void {
  _askListeners.add(cb);
  cb([..._pendingAsks]);
  return () => {
    _askListeners.delete(cb);
  };
}

/** 绑定一次 IPC 事件（ChatPanel 挂载时调用，幂等） */
export function bindAskEvents(): void {
  if (_askIpcBound) return;
  _askIpcBound = true;

  window.udash.onAgentAsk((payload) => {
    if (!payload?.requestId) return;
    if (_pendingAsks.some((a) => a.requestId === payload.requestId)) return;
    _pendingAsks = [
      ..._pendingAsks,
      {
        requestId: payload.requestId,
        title: payload.title || "需要你确认",
        questions: Array.isArray(payload.questions) ? payload.questions : [],
      },
    ];
    notifyAskChange();
  });

  // 超时 / 窗口销毁 / 已在别处作答 → 收起卡片
  window.udash.onAgentAskResolved((payload) => {
    if (!payload?.requestId) return;
    const before = _pendingAsks.length;
    _pendingAsks = _pendingAsks.filter((a) => a.requestId !== payload.requestId);
    if (_pendingAsks.length !== before) notifyAskChange();
  });
}

/** 提交作答；false 表示这次提问已经失效（超时等） */
export async function answerAsk(requestId: string, answers: AskAnswer[]): Promise<boolean> {
  const normalized: AskAnswer[] = answers
    .map((a) => {
      const selected = Array.isArray(a.selected) ? a.selected.filter((s) => !!s) : [];
      const text = typeof a.text === "string" ? a.text.trim() : "";
      return {
        id: a.id,
        ...(selected.length > 0 ? { selected } : {}),
        ...(text ? { text } : {}),
      };
    })
    .filter((a) => a.selected || a.text);

  let ok = false;
  try {
    ok = await window.udash.agentAskAnswer(requestId, normalized);
  } catch {
    ok = false;
  }
  _pendingAsks = _pendingAsks.filter((a) => a.requestId !== requestId);
  notifyAskChange();
  return ok;
}

// ---- LLM Request Body Debug 监听器 ----

let _llmBodyListeners: Array<(body: { messages: any[]; tools: any[] }) => void> = [];

export function onLLMRequestBody(cb: (body: { messages: any[]; tools: any[] }) => void): () => void {
  _llmBodyListeners.push(cb);
  return () => {
    const i = _llmBodyListeners.indexOf(cb);
    if (i >= 0) _llmBodyListeners.splice(i, 1);
  };
}

// ---- 全局监听器 ----

let _listenerCleanup: (() => void) | null = null;
/** Per-session 回调映射：sessionId → callback */
let _sessionCallbacks = new Map<string, Array<(event: StreamEvent) => void>>();
let _activeChatIds = new Map<string, string>();

function ensureGlobalListener() {
  if (_listenerCleanup) return;
  _listenerCleanup = window.udash.onAgentNotification((method, params) => {
    if (method === "agent/stream") {
      const event = params as StreamEvent;

      // 处理 LLM 请求体调试事件
      if (event.type === "llm_request_body") {
        for (const cb of _llmBodyListeners) {
          cb({ messages: (event as any).messages, tools: (event as any).tools });
        }
        return;
      }

      // 处理队列状态通知
      if (event.type === "queue_status") {
        _queuedItems = event.items ?? [];
        _active = event.active ?? false;
        _activeSessionIds = new Set(event.activeSessionIds ?? []);
        notifyQueueChange();
        notifyActiveChange();
        return;
      }

      // 处理 steer 应用通知
      if (event.type === "steer_applied") {
        for (const cb of _steerAppliedListeners) {
          cb(event.content ?? "");
        }
        return;
      }

      // 处理索引进度通知（异步，不进入流回调）
      if (event.type === "indexing_status") {
        for (const cb of _indexingListeners) {
          cb((event as any).phase ?? "");
        }
        return;
      }

      // 处理 CodeSearch 索引进度通知
      if (event.type === "code_indexing_status") {
        const ev = event as any;
        for (const cb of _codeIndexingListeners) {
          cb({ phase: ev.phase ?? "", percent: ev.percent ?? 0, currentFile: ev.currentFile, model: ev.model });
        }
        return;
      }

      // 处理 Plan 生成通知
      if (event.type === "plan_generated") {
        for (const cb of _planGeneratedListeners) {
          cb(event);
        }
        return;
      }

      // 处理 Plan 步骤更新通知
      if (event.type === "plan_step_update" || event.type === "plan_complete") {
        for (const cb of _planUpdateListeners) {
          cb(event);
        }
        return;
      }

      // 处理 Todo 列表更新通知
      if (event.type === "todo_update") {
        const todos = (event.todos ?? []) as TodoItem[];
        for (const cb of _todoUpdateListeners) {
          cb(todos);
        }
        return;
      }

      // 处理 Chain 事件通知
      if (event.type === "chain_next") {
        const task = event.task as ChainTask;
        const idx = event.index ?? 0;
        const total = event.total ?? 0;
        for (const cb of _chainNextListeners) {
          cb({ task, index: idx, total });
        }
        return;
      }
      if (event.type === "chain_done") {
        for (const cb of _chainDoneListeners) cb();
        return;
      }
      if (event.type === "chain_continue") {
        for (const cb of _chainContinueListeners) cb();
        return;
      }

      // 处理自动化事件 (automation_started / automation_completed / automation_failed)
      if (
        event.type === "automation_started" ||
        event.type === "automation_completed" ||
        event.type === "automation_failed"
      ) {
        const listeners = _notificationListeners.get("automation/task-due");
        if (listeners) {
          for (const cb of listeners) cb(event);
        }
        return;
      }

      // 处理 token 占比通知
      if (event.type === "context_usage") {
        const ev = event as any;
        for (const cb of _contextUsageListeners) {
          cb({ currentTokens: ev.currentTokens ?? 0, maxTokens: ev.maxTokens ?? 128000 });
        }
        return;
      }

      // 按 _sid 分发到对应 session 的回调（per-session 并发路由）
      const sid = (event as any)._sid as string | undefined;
      if (sid && _sessionCallbacks.has(sid)) {
        const cbs = _sessionCallbacks.get(sid)!;
        if (cbs.length > 0) cbs[0](event);
      }
    }

    // 非 stream 通知：分发给注册的监听器
    const listeners = _notificationListeners.get(method);
    if (listeners) {
      for (const cb of listeners) cb(params);
    }
  });
}

/** 随消息发送的图片（已上传到 DeepSeek Files API） */
export type ChatImageInput = {
  fileId: string;
  /** 仅用于追踪与展示，不会发给模型 */
  filename?: string;
};

function _randomId(): string {
  return Math.random().toString(36).slice(2, 10);
}

// ---- 内部：单次 chat 的流式处理 ----

async function _chatInternal(
  message: string,
  onEvent: (state: StreamState) => void,
  sessionId?: string,
  mode?: AgentMode,
  allowedTools?: string[],
  images?: ChatImageInput[],
): Promise<void> {
  const id = _randomId();

  // 发送前确保 LLM 配置已到达 agent-core。失败不阻断：
  // 真正的失败原因由随后的 agent/chat 报出来，比在这里静默吞掉更清楚。
  await syncActiveModelConfig();

  // 记录到本地队列追踪（用于 UI 展示）
  _queuedItems.push({ id, message });
  notifyQueueChange();

  const state: StreamState = {
    status: "thinking",
    blocks: [],
    done: false,
    error: null,
  };

  // 跨轮次标记：planning 事件后，下一段 thinking 应创建新 block
  let needNewThinkingBlock = false;
  // 跨轮次标记：planning 事件后，下一段 text 应创建新 block（防止跨轮次合并）
  let needNewTextBlock = false;

  const lastBlock = (type: StreamBlock["type"]) => {
    for (let i = state.blocks.length - 1; i >= 0; i--) {
      if (state.blocks[i].type === type) return state.blocks[i];
    }
    return null;
  };

  ensureGlobalListener();
  const cb = (event: StreamEvent) => {
    switch (event.type) {
      case "thinking_start":
        break;

      case "thinking_delta": {
        const prev = needNewThinkingBlock ? null : lastBlock("thinking");
        if (prev && prev.type === "thinking") {
          prev.content += event.content ?? "";
        } else {
          state.blocks.push({ type: "thinking", content: event.content ?? "" });
        }
        needNewThinkingBlock = false;
        state.status = "thinking";
        break;
      }

      case "thinking_end":
        break;

      case "recalling":
        state.status = "recalling";
        break;

      case "context_ready":
        state.status = "thinking";
        break;

      case "text_delta": {
        const content = event.content ?? "";
        if (!content) break;
        const prev = needNewTextBlock ? null : lastBlock("text");
        if (prev && prev.type === "text") {
          prev.content += content;
        } else {
          state.blocks.push({ type: "text", content });
        }
        needNewTextBlock = false;
        break;
      }

      case "tool_call": {
        const call = event.call;
        if (!call) break;
        const existing = state.blocks.find(
          (b) => b.type === "tool" && b.call.id === call.id,
        ) as { type: "tool"; call: ToolCallState } | undefined;
        if (existing) {
          existing.call.arguments =
            call.function?.arguments ?? existing.call.arguments;
          existing.call.name = call.function?.name ?? existing.call.name;
          if (existing.call.status === "pending") existing.call.status = "running";
        } else {
          state.blocks.push({
            type: "tool",
            call: {
              id: call.id,
              name: call.function?.name ?? "",
              arguments: call.function?.arguments ?? "",
              status: "pending",
            },
          });
        }
        break;
      }

      case "tool_executing":
        state.status = "executing";
        break;

      case "tool_progress": {
        const progBlock = state.blocks.find(
          (b) => b.type === "tool" && b.call.id === event.callId,
        ) as { type: "tool"; call: ToolCallState } | undefined;
        if (progBlock) {
          progBlock.call.preview = (event as any).preview;
        }
        break;
      }

      case "tool_result": {
        state.pendingApproval = undefined;
        const block = state.blocks.find(
          (b) => b.type === "tool" && b.call.id === event.callId,
        ) as { type: "tool"; call: ToolCallState } | undefined;
        if (block) {
          block.call.status = event.result?.error ? "error" : "completed";
          block.call.result = event.result
            ? {
                success: event.result.success,
                output: event.result.output,
                error: event.result.error,
                diff: event.result.diff,
              }
            : { success: false, output: "", error: "no result" };
        }
        // 通知文件变更（agent 编辑/写入文件后自动在编辑器中打开）
        if (event.result?.diff?.file_path && !event.result?.error) {
          for (const cb of _fileChangedListeners) {
            cb(event.result.diff.file_path);
          }
        }
        break;
      }

      case "planning":
        state.status = "planning";
        needNewThinkingBlock = true;
        needNewTextBlock = true;
        break;

      case "mcp_started": {
        // @插件 触发的插件启动提示 —— 不带这条，用户在界面上分不出
        // 「插件真的起来了」和「插件名打错了所以什么都没发生」
        const plugin = event.plugin ?? "";
        if (plugin) {
          state.blocks.push({ type: "mcp", plugin, tools: event.tools ?? [] });
        }
        break;
      }

      case "approval_needed":
        state.status = "awaiting_approval";
        state.pendingApproval = {
          toolName: (event as any).toolName ?? "unknown",
          toolId: (event as any).toolId ?? "",
          arguments: (event as any).arguments ?? "{}",
        };
        break;

      // SubAgent 探索事件
      case "subagent_start": {
        const ev = event as any;
        // 查找匹配的 tool call block（可能尚未创建，也可能已通过 tool_call 事件创建）
        let block = state.blocks.find(
          (b) => b.type === "tool" && b.call.id === ev.callId,
        ) as { type: "tool"; call: ToolCallState } | undefined;
        if (block) {
          block.call.subAgentPrompt = ev.prompt ?? "";
          block.call.trace = [];
          block.call.status = "running";
        }
        break;
      }

      case "subagent_delta": {
        const ev = event as any;
        const block = state.blocks.find(
          (b) => b.type === "tool" && b.call.id === ev.callId,
        ) as { type: "tool"; call: ToolCallState } | undefined;
        if (block && ev.trace) {
          if (!block.call.trace) block.call.trace = [];
          block.call.trace.push(ev.trace as SubAgentTraceEntry);
        }
        break;
      }

      case "subagent_end": {
        const ev = event as any;
        const block = state.blocks.find(
          (b) => b.type === "tool" && b.call.id === ev.callId,
        ) as { type: "tool"; call: ToolCallState } | undefined;
        if (block) {
          // 子Agent 完成，但状态由后续的 tool_result 事件标记为 completed
          // 这里仅记录结论文本
          if (!block.call.result) {
            block.call.result = { success: true, output: ev.conclusion ?? "" };
          } else {
            block.call.result.output = ev.conclusion ?? "";
          }
        }
        break;
      }

      case "subagent_text": {
        const ev = event as any;
        const block = state.blocks.find(
          (b) => b.type === "tool" && b.call.id === ev.callId,
        ) as { type: "tool"; call: ToolCallState } | undefined;
        if (block) {
          block.call.streamText = (block.call.streamText ?? "") + (ev.content ?? "");
        }
        break;
      }

      case "done":
        state.done = true;
        // 先调 onEvent（让 sending 重置），再清理队列
        { const activeId = _activeChatIds.get(cbKey); if (activeId === id) {
          onEvent(structuredClone(state));
          _activeChatIds.delete(cbKey);
        } }
        { const cbsD = _sessionCallbacks.get(cbKey); if (cbsD) { const i = cbsD.indexOf(cb); if (i >= 0) cbsD.splice(i, 1); } }
        break;

      case "error":
        state.error = event.message ?? "Unknown error";
        state.done = true;
        { const activeId = _activeChatIds.get(cbKey); if (activeId === id) {
          onEvent(structuredClone(state));
          _activeChatIds.delete(cbKey);
        } }
        { const cbsE = _sessionCallbacks.get(cbKey); if (cbsE) { const i = cbsE.indexOf(cb); if (i >= 0) cbsE.splice(i, 1); } }
        break;
    }

    // 仅当这是活跃消息时，才推送 UI 更新
    if (_activeChatIds.get(cbKey) === id) {
      onEvent(structuredClone(state));
    }
  };

  const cbKey = sessionId ?? "default";
  _activeChatIds.set(cbKey, id);
  if (!_sessionCallbacks.has(cbKey)) _sessionCallbacks.set(cbKey, []);
  _sessionCallbacks.get(cbKey)!.push(cb);

  try {
    const result = (await agent.request("agent/chat", {
      message,
      sessionId: sessionId ?? "default",
      workspaceRoot: _workspaceRoot || undefined,
      mode: mode ?? "agent",
      allowedTools: allowedTools ?? undefined,
      // 只有真正上传成功的附件才会进这里；UI 侧的占位项由调用方先过滤掉
      images: images && images.length > 0 ? images : undefined,
    })) as { error?: string };

    if (result && typeof result.error === "string" && !state.done) {
      // 配置在 agent-core 侧丢了（进程重启等）：清掉同步标记，
      // 下一次发送会自动重新推送，不用让用户去点设置。
      if (result.error.includes("未配置 LLM API Key")) _syncedModelName = null;
      state.error = result.error;
      state.done = true;
      { const cbsR = _sessionCallbacks.get(cbKey); if (cbsR) { const i = cbsR.indexOf(cb); if (i >= 0) cbsR.splice(i, 1); } }
      onEvent(structuredClone(state));
    }
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    if (!state.done) {
      state.error = msg;
      state.done = true;
      { const cbsC = _sessionCallbacks.get(cbKey); if (cbsC) { const i = cbsC.indexOf(cb); if (i >= 0) cbsC.splice(i, 1); } }
      onEvent(structuredClone(state));
    }
  } finally {
    // 从本地追踪中移除
    _queuedItems = _queuedItems.filter((q) => q.id !== id);
    notifyQueueChange();
  }
}

/** 前端 Todo 类型 (匹配后端 TodoItem) */
export type TodoItem = {
  id: string;
  content: string;
  status: "pending" | "in_progress" | "completed" | "cancelled";
  dependencies?: string[];
};

export const agent = {
  /** 发送 JSON-RPC 请求 */
  async request(method: string, params?: unknown): Promise<unknown> {
    return window.udash.agentRequest(method, params);
  },

  /** 启动流式监听（全局回退，用于非特定 session 的场景） */
  listenStream(callback: (event: StreamEvent) => void): () => void {
    ensureGlobalListener();
    const key = "default";
    if (!_sessionCallbacks.has(key)) _sessionCallbacks.set(key, []);
    _sessionCallbacks.get(key)!.push(callback);
    return () => {
      const cbs = _sessionCallbacks.get(key);
      if (cbs) {
        const i = cbs.indexOf(callback);
        if (i >= 0) cbs.splice(i, 1);
      }
    };
  },

  /**
   * 发送聊天消息。
   * 后端 agent/chat 自动处理排队：若当前有活跃 turn 则入队等待，否则立即执行。
   */
  async chat(
    message: string,
    onEvent: (state: StreamState) => void,
    sessionId?: string,
    mode?: AgentMode,
    allowedTools?: string[],
    images?: ChatImageInput[],
  ): Promise<void> {
    await _chatInternal(message, onEvent, sessionId, mode, allowedTools, images);
  },

  /**
   * Steer：向当前正在运行的 turn 注入额外输入。
   * 注入内容将在下一轮 tool loop 中作为 user message 追加。
   */
  async steer(input: string): Promise<void> {
    await agent.request("chat/steer", { input });
  },

  /**
   * 设置工作目录。
   *
   * projectType 可选：learn 项目的工作目录是「资料文件夹」（<root>/files），
   * 那里没有 .udash/project.json，必须显式带上类型，CodeSearch 索引才会按
   * 文档模式（info/learn）扫描，而不是按代码项目扫描。
   */
  setWorkspace(root: string, projectType?: ProjectType): void {
    _workspaceRoot = root;
    this.request("workspace/change", { root, projectType }).catch(() => {});
  },

  /** 获取当前工作目录 */
  getWorkspace(): string {
    return _workspaceRoot;
  },

  /** 是否正在活跃（任意 session 处理 turn 中） */
  get isActive(): boolean {
    return _active;
  },

  /** 同步查询指定 session 是否正在处理 turn（基于 queue_status 推送的 activeSessionIds） */
  isSessionActiveSync(sessionId: string): boolean {
    return _activeSessionIds.has(sessionId);
  },

  /** 异步查询指定 session 是否活跃（回退到 RPC，保证准确性） */
  async isSessionActive(sessionId: string): Promise<boolean> {
    // 优先使用同步缓存
    if (_activeSessionIds.has(sessionId)) return true;
    try {
      const r = await this.request("session/active", { sessionId }) as any;
      return r?.active ?? false;
    } catch { return false; }
  },

  /** 获取当前排队列表 */
  get queue(): QueuedItem[] {
    return [..._queuedItems];
  },

  /** 取消队列中指定 id 的消息 */
  async cancelQueuedMessage(id: string): Promise<void> {
    await agent.request("chat/cancel", { id });
  },

  /** 停止当前请求 + 清空队列 */
  async stopChat(): Promise<void> {
    _activeChatIds.clear();
    // 中断时把还没作答的提问卡片收起（主进程那侧的等待会自然超时，不影响后续对话）
    if (_pendingAsks.length > 0) {
      _pendingAsks = [];
      notifyAskChange();
    }
    await agent.request("chat/abort");
  },

  /** 监听队列变化 */
  onQueueChange(callback: (queue: QueuedItem[]) => void): () => void {
    _queueListeners.add(callback);
    return () => _queueListeners.delete(callback);
  },

  /** 监听活跃状态变化 */
  onActiveChange(callback: (active: boolean) => void): () => void {
    _activeListeners.add(callback);
    return () => _activeListeners.delete(callback);
  },

  /** 监听 steer 已应用事件 */
  onSteerApplied(callback: (content: string) => void): () => void {
    _steerAppliedListeners.add(callback);
    return () => _steerAppliedListeners.delete(callback);
  },

  /** 监听索引进度变化（异步后台任务） */
  onIndexingChange(callback: (phase: string) => void): () => void {
    _indexingListeners.add(callback);
    return () => _indexingListeners.delete(callback);
  },

  /** 监听 CodeSearch 索引进度变化 */
  onCodeIndexingChange(callback: (status: { phase: string; percent: number; currentFile?: string; model?: { source: string; name: string } }) => void): () => void {
    ensureGlobalListener();
    _codeIndexingListeners.add(callback);
    return () => _codeIndexingListeners.delete(callback);
  },

  /** 查询指定项目的 CodeSearch 索引状态 */
  async codeIndexStatus(projectPath: string): Promise<{
    exists: boolean;
    models: string[];
    lastIndexed: string | null;
    chunkCount: number;
    indexing: boolean;
  }> {
    return this.request("code-index/status", { projectPath }) as Promise<{
      exists: boolean;
      models: string[];
      lastIndexed: string | null;
      chunkCount: number;
      indexing: boolean;
    }>;
  },

  /** 强制重建当前工作区的 CodeSearch 索引 */
  async rebuildCodeIndex(): Promise<{ ok: boolean }> {
    return this.request("code-index/rebuild") as Promise<{ ok: boolean }>;
  },

  /** 增量更新当前工作区的 CodeSearch 索引 */
  async updateCodeIndex(): Promise<{ ok: boolean }> {
    return this.request("code-index/update") as Promise<{ ok: boolean }>;
  },

  /** 删除指定项目的 CodeSearch 索引文件 */
  async deleteCodeIndex(projectPath: string): Promise<{ ok: boolean }> {
    return this.request("code-index/delete", { projectPath }) as Promise<{ ok: boolean }>;
  },

  /** 健康检查 */
  async health(): Promise<{ status: string; version: string }> {
    return this.request("health") as Promise<{ status: string; version: string }>;
  },

  /** 获取配置 */
  async getConfig(): Promise<unknown> {
    return this.request("config/get");
  },

  // ==========================================================
  // 会话管理
  // ==========================================================

  async createSession(
    workspaceRoot?: string,
    compressionMode?: "async" | "sync" | "manual",
  ): Promise<{
    sessionId: string;
    state: string;
    workspaceRoot?: string;
    compressionMode?: string;
    createdAt: number;
  }> {
    return this.request("session/create", { workspaceRoot, compressionMode }) as Promise<any>;
  },

  async listSessions(workspaceRoot?: string): Promise<{
    sessions: Array<{
      id: string;
      state: string;
      workspaceRoot?: string;
      title?: string;
      compressionMode?: string;
      createdAt: number;
    }>;
  }> {
    return this.request("session/list", { workspaceRoot }) as Promise<any>;
  },

  async switchSession(sessionId: string): Promise<{ switched: boolean }> {
    return this.request("session/switch", { sessionId }) as Promise<any>;
  },

  async deleteSession(sessionId: string): Promise<{ deleted: boolean }> {
    return this.request("session/delete", { sessionId }) as Promise<any>;
  },

  /** 获取会话历史消息。turns 是原始轮次（一轮含多条消息），用于按轮展示对话 */
  async getSessionHistory(
    sessionId: string,
  ): Promise<{ history: any[]; turns: any[]; ctxTokens?: number }> {
    const result = (await this.request("session/history", { sessionId })) as any;
    return {
      history: result.history ?? [],
      turns: result.turns ?? [],
      ctxTokens: result.ctxTokens,
    };
  },

  /** Fork 会话：复制截止到指定 turn 的历史到新会话 */
  async forkSession(sessionId: string, cutoffTurnIndex: number): Promise<{
    sessionId: string;
    state: string;
    workspaceRoot?: string;
    compressionMode?: string;
    createdAt: number;
  } | null> {
    try {
      const result = await this.request("session/fork", { sessionId, cutoffTurnIndex }) as any;
      if (result?.error) return null;
      return result as any;
    } catch {
      return null;
    }
  },

  /** Copy 会话：完整复制全部 turns */
  async copySession(sessionId: string): Promise<{
    sessionId: string;
    state: string;
    workspaceRoot?: string;
    compressionMode?: string;
    createdAt: number;
  } | null> {
    try {
      const result = await this.request("session/copy", { sessionId }) as any;
      if (result?.error) return null;
      return result as any;
    } catch {
      return null;
    }
  },

  /** 为会话生成标题（LLM 总结或首条消息截断） */
  async generateSessionTitle(sessionId: string): Promise<string> {
    const result = (await this.request("session/title", { sessionId })) as any;
    return result.title ?? "";
  },

  // ==========================================================
  // 工具审批
  // ==========================================================

  async approveTool(): Promise<void> {
    await this.request("tool/approve");
  },

  async rejectTool(): Promise<void> {
    await this.request("tool/reject");
  },

  // ==========================================================
  // ask_user 交互式提问
  // ==========================================================

  /** 提交选择卡片的作答 */
  async answerAsk(requestId: string, answers: AskAnswer[]): Promise<boolean> {
    return answerAsk(requestId, answers);
  },

  // ==========================================================
  // 文件操作
  // ==========================================================

  /** Undo 文件变更：回退到编辑前的原始内容 */
  async revertFile(filePath: string, originalContent: string): Promise<void> {
    await this.request("file/revert", { file_path: filePath, original_content: originalContent });
  },

  // ==========================================================
  // Plan 操作
  // ==========================================================

  /** 查询 Plan 状态 */
  async planStatus(sessionId: string): Promise<{ exists: boolean; plan: any; path: string }> {
    return this.request("plan/status", { sessionId }) as Promise<any>;
  },

  /** 查询 Todo 列表状态 */
  async todoStatus(sessionId: string): Promise<{ todos: TodoItem[] }> {
    return this.request("todo/status", { sessionId }) as Promise<any>;
  },

  /** 执行计划 */
  async executePlan(sessionId: string): Promise<{ turnId: string; planPath: string }> {
    return this.request("plan/execute", { sessionId }) as Promise<any>;
  },

  /** 监听 Plan 生成事件 */
  onPlanGenerated(callback: (event: any) => void): () => void {
    _planGeneratedListeners.add(callback);
    return () => _planGeneratedListeners.delete(callback);
  },

  /** 监听 Plan 步骤更新事件 */
  onPlanUpdate(callback: (event: any) => void): () => void {
    _planUpdateListeners.add(callback);
    return () => _planUpdateListeners.delete(callback);
  },

  /** 监听 Todo 列表更新事件 (todo_update) */
  onTodoUpdate(callback: (todos: TodoItem[]) => void): () => void {
    _todoUpdateListeners.add(callback);
    return () => _todoUpdateListeners.delete(callback);
  },

  /** 监听 token 占比事件 (context_usage) */
  onContextUsage(callback: (usage: { currentTokens: number; maxTokens: number }) => void): () => void {
    _contextUsageListeners.add(callback);
    return () => _contextUsageListeners.delete(callback);
  },

  /** 监听 agent 文件变更（EditFile/WriteFile 完成后自动打开文件） */
  onFileChanged(callback: (filePath: string) => void): () => void {
    _fileChangedListeners.add(callback);
    return () => _fileChangedListeners.delete(callback);
  },

  // ==========================================================
  // Chain 操作
  // ==========================================================

  /** 添加任务到链队列 */
  async chainAdd(sessionId: string, tasks: Array<{ name: string; description: string; supplement?: string }>): Promise<{ chain: ChainState }> {
    return this.request("chain/add", { sessionId, tasks }) as Promise<any>;
  },

  /** 删除链队列中的任务 */
  async chainDelete(sessionId: string, taskId: string): Promise<{ chain: ChainState }> {
    return this.request("chain/delete", { sessionId, taskId }) as Promise<any>;
  },

  /** 查询链队列状态 */
  async chainStatus(sessionId: string): Promise<{ chain: ChainState }> {
    return this.request("chain/status", { sessionId }) as Promise<any>;
  },

  /** 清空链队列 */
  async chainClear(sessionId: string): Promise<{ cleared: boolean }> {
    return this.request("chain/clear", { sessionId }) as Promise<any>;
  },

  /** 推进链队列到下一个任务 */
  async chainAdvance(sessionId: string): Promise<{ task: ChainTask | null; chain: ChainState }> {
    return this.request("chain/advance", { sessionId }) as Promise<any>;
  },

  /** 监听链队列推进事件 (chain_next) */
  onChainNext(callback: (event: { task: ChainTask; index: number; total: number }) => void): () => void {
    _chainNextListeners.add(callback);
    return () => _chainNextListeners.delete(callback);
  },

  /** 监听链队列完成事件 (chain_done) */
  onChainDone(callback: () => void): () => void {
    _chainDoneListeners.add(callback);
    return () => _chainDoneListeners.delete(callback);
  },

  /** 监听链队列继续事件 (chain_continue — 还有更多任务) */
  onChainContinue(callback: () => void): () => void {
    _chainContinueListeners.add(callback);
    return () => _chainContinueListeners.delete(callback);
  },

  /** 监听任意后端通知（如 automation/task-due） */
  onNotification(method: string, callback: (params: any) => void): () => void {
    ensureGlobalListener();
    let set = _notificationListeners.get(method);
    if (!set) {
      set = new Set();
      _notificationListeners.set(method, set);
    }
    set.add(callback);
    return () => {
      set?.delete(callback);
      if (set?.size === 0) _notificationListeners.delete(method);
    };
  },
};

// ==========================================================
// Model 配置管理
// ==========================================================

export type ModelConfig = {
  name: string;
  baseUrl: string;
  apiKey: string;
};

const MODELS_KEY = "udash_models";
const ACTIVE_MODEL_KEY = "udash_active_model";

/** 获取保存的所有模型列表 */
export function getModels(): ModelConfig[] {
  try {
    const raw = localStorage.getItem(MODELS_KEY);
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
}

/** 将当前激活模型的配置推给 agent-core；成功后记住已同步的模型名 */
let _syncedModelName: string | null = null;

/** 保存模型列表：配置可能被改过，让下一次发送重新推一遍 */
export function saveModels(models: ModelConfig[]): void {
  localStorage.setItem(MODELS_KEY, JSON.stringify(models));
  _syncedModelName = null;
}

/** 获取当前激活的模型名 */
export function getActiveModel(): string | null {
  return localStorage.getItem(ACTIVE_MODEL_KEY);
}

/** 设置当前激活的模型名 */
export function setActiveModel(name: string): void {
  localStorage.setItem(ACTIVE_MODEL_KEY, name);
}

/** 应用指定模型配置到后端 */
export async function applyModelConfig(model: ModelConfig): Promise<void> {
  await agent.request("config/set", {
    baseUrl: model.baseUrl,
    apiKey: model.apiKey,
    model: model.name,
  });
}

/**
 * 确保当前激活模型的 baseUrl/apiKey/model 已经推给 agent-core。
 *
 * 为什么不能只在界面挂载时推一次：
 *   - agent-core 是独立进程，挂载那一刻它可能还没开始读 stdin（推送被吞）
 *   - 进程重启后内存配置回到默认值（默认 baseUrl + 空 key）
 *   - localStorage 里的 active model 名可能与列表不同步（改名/删除过），
 *     于是"找得到就推"的分支直接跳过，配置永远上不去
 * 这些情况表现完全一样：明明配了 key，聊天却报"未配置"、URL 还是 api.openai.com。
 *
 * 所以改成发送前确认一次：名字与上次成功同步的一致就跳过，几乎零成本。
 */
export async function syncActiveModelConfig(force = false): Promise<boolean> {
  const models = getModels();
  if (models.length === 0) return false;

  const active = getActiveModel();
  // active 指向已不存在（改名/删除）的模型时回退到第一个，而不是直接放弃
  const model = (active ? models.find((m) => m.name === active) : undefined) ?? models[0];
  if (!model) return false;

  if (!force && _syncedModelName === model.name) return true;

  try {
    await applyModelConfig(model);
    // 顺手纠正 active model 名，避免下次又走错分支
    if (active !== model.name) setActiveModel(model.name);
    _syncedModelName = model.name;
    return true;
  } catch {
    // 保持未同步状态：下一次发送会再试
    return false;
  }
}