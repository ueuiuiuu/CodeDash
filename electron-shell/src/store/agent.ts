/**
 * Agent IPC 通信层
 *
 * 封装 window.udash API，提供类型安全的 agent-core 调用。
 * 管理流式事件的状态，按时间顺序累积 blocks。
 * 队列与 steer 由 agent-core 后端统一处理。
 */

// ---- 类型定义 ----

/** 与 agent-core 对齐的 diff 结构 */
export type ToolDiff = {
  file_path: string;
  line_start: number;
  old_lines: string[];
  new_lines: string[];
};

export type ToolCallResult = {
  success: boolean;
  output: string;
  error?: string;
  diff?: ToolDiff;
};

export type ToolCallState = {
  id: string;
  name: string;
  arguments: string;
  status: "pending" | "running" | "completed" | "error";
  result?: ToolCallResult;
};

/** 流式输出中的一个有序 block */
export type StreamBlock =
  | { type: "thinking"; content: string }
  | { type: "text"; content: string }
  | { type: "tool"; call: ToolCallState };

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
};

// ---- 队列（前端只做 UI 追踪，实际排队由后端处理） ----

export type QueuedItem = {
  id: string;
  message: string;
};

let _queuedItems: QueuedItem[] = [];
let _active = false;
let _workspaceRoot = "";
let _queueListeners: Set<(queue: QueuedItem[]) => void> = new Set();
let _activeListeners: Set<(active: boolean) => void> = new Set();
let _steerAppliedListeners: Set<(content: string) => void> = new Set();
let _indexingListeners: Set<(phase: string) => void> = new Set();

function notifyQueueChange() {
  for (const cb of _queueListeners) cb([..._queuedItems]);
}

function notifyActiveChange() {
  for (const cb of _activeListeners) cb(_active);
}

// ---- 全局监听器 ----

let _listenerCleanup: (() => void) | null = null;
let _streamCallbacks: Set<(event: StreamEvent) => void> = new Set();

function ensureGlobalListener() {
  if (_listenerCleanup) return;
  _listenerCleanup = window.udash.onAgentNotification((method, params) => {
    if (method === "agent/stream") {
      const event = params as StreamEvent;

      // 处理队列状态通知
      if (event.type === "queue_status") {
        _queuedItems = event.items ?? [];
        _active = event.active ?? false;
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

      // 分发给流监听器
      for (const cb of _streamCallbacks) {
        cb(event);
      }
    }
  });
}

function _randomId(): string {
  return Math.random().toString(36).slice(2, 10);
}

// ---- 内部：单次 chat 的流式处理 ----

async function _chatInternal(
  message: string,
  onEvent: (state: StreamState) => void,
  sessionId?: string,
): Promise<void> {
  const id = _randomId();

  // 记录到本地队列追踪（用于 UI 展示）
  _queuedItems.push({ id, message });
  notifyQueueChange();

  const state: StreamState = {
    status: "thinking",
    blocks: [],
    done: false,
    error: null,
  };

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
        const prev = lastBlock("thinking");
        if (prev && prev.type === "thinking") {
          prev.content += event.content ?? "";
        } else {
          state.blocks.push({ type: "thinking", content: event.content ?? "" });
        }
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
        const prev = lastBlock("text");
        if (prev && prev.type === "text") {
          prev.content += content;
        } else {
          state.blocks.push({ type: "text", content });
        }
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
        break;
      }

      case "planning":
        state.status = "planning";
        break;

      case "approval_needed":
        state.status = "awaiting_approval";
        state.pendingApproval = {
          toolName: (event as any).toolName ?? "unknown",
          toolId: (event as any).toolId ?? "",
          arguments: (event as any).arguments ?? "{}",
        };
        break;

      case "done":
        state.done = true;
        _streamCallbacks.delete(cb);
        break;

      case "error":
        state.error = event.message ?? "Unknown error";
        state.done = true;
        _streamCallbacks.delete(cb);
        break;
    }

    onEvent(structuredClone(state));
  };

  _streamCallbacks.add(cb);

  try {
    const result = (await agent.request("agent/chat", {
      message,
      sessionId: sessionId ?? "default",
      workspaceRoot: _workspaceRoot || undefined,
    })) as { error?: string };

    if (result && typeof result.error === "string" && !state.done) {
      state.error = result.error;
      state.done = true;
      _streamCallbacks.delete(cb);
      onEvent(structuredClone(state));
    }
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    if (!state.done) {
      state.error = msg;
      state.done = true;
      _streamCallbacks.delete(cb);
      onEvent(structuredClone(state));
    }
  } finally {
    // 从本地追踪中移除
    _queuedItems = _queuedItems.filter((q) => q.id !== id);
    notifyQueueChange();
  }
}

export const agent = {
  /** 发送 JSON-RPC 请求 */
  async request(method: string, params?: unknown): Promise<unknown> {
    return window.udash.agentRequest(method, params);
  },

  /** 启动流式监听 */
  listenStream(callback: (event: StreamEvent) => void): () => void {
    ensureGlobalListener();
    _streamCallbacks.add(callback);
    return () => {
      _streamCallbacks.delete(callback);
      if (_streamCallbacks.size === 0 && _listenerCleanup) {
        _listenerCleanup();
        _listenerCleanup = null;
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
  ): Promise<void> {
    await _chatInternal(message, onEvent, sessionId);
  },

  /**
   * Steer：向当前正在运行的 turn 注入额外输入。
   * 注入内容将在下一轮 tool loop 中作为 user message 追加。
   */
  async steer(input: string): Promise<void> {
    await agent.request("chat/steer", { input });
  },

  /** 设置工作目录 */
  setWorkspace(root: string): void {
    _workspaceRoot = root;
    this.request("workspace/change", { root }).catch(() => {});
  },

  /** 是否正在活跃（处理 turn 中） */
  get isActive(): boolean {
    return _active;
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
  ): Promise<{
    sessionId: string;
    state: string;
    workspaceRoot?: string;
    createdAt: number;
  }> {
    return this.request("session/create", { workspaceRoot }) as Promise<any>;
  },

  async listSessions(workspaceRoot?: string): Promise<{
    sessions: Array<{
      id: string;
      state: string;
      workspaceRoot?: string;
      title?: string;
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

  /** 获取会话历史消息 */
  async getSessionHistory(sessionId: string): Promise<any[]> {
    const result = (await this.request("session/history", { sessionId })) as any;
    return result.history ?? [];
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
};