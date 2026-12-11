/**
 * Git Agent Store — GitPanel 内嵌 Agent 对话的会话管理
 *
 * 职责:
 *  1. 管理一个独立的 Git 专用 Agent 会话（不显示在 Sessions 列表中）
 *  2. 记忆持久化（localStorage 存 sessionId，后端存对话历史）
 *  3. reset() 清除记忆重新开始
 *  4. 状态管理遵循 store/ 的自定义订阅模式
 */

import { agent, type StreamState } from "./agent";

// ─── 常量 ────────────────────────────────────────────────

const GIT_SESSION_KEY = "udash_git_agent_session";

const GIT_SYSTEM_CONTEXT = `You are a Git expert assistant integrated into CodeDash. You help users with:
- Git operations explanation and guidance
- Branch management, merging, rebasing strategies
- Commit history analysis and graph reading
- Conflict resolution advice
- Workflow recommendations (GitFlow, trunk-based, etc.)
- Understanding git commands and their effects

Always give concise, actionable advice. When the user asks you to perform a git operation, explain what needs to be done - but note that they can use the Git panel UI for staging, committing, pushing, etc.`;

// ─── 类型 ────────────────────────────────────────────────

export interface GitAgentMessage {
  role: "user" | "assistant";
  content: string;
}

export interface GitAgentState {
  messages: GitAgentMessage[];
  sessionId: string | null;
  streaming: boolean;
  error: string | null;
}

// ─── 状态 ────────────────────────────────────────────────

let _state: GitAgentState = {
  messages: [],
  sessionId: null,
  streaming: false,
  error: null,
};

const _listeners = new Set<() => void>();

function notify(): void {
  for (const fn of _listeners) fn();
}

// ─── 工具函数 ────────────────────────────────────────────

/** 提取 StreamState 中的纯文本内容 */
function extractText(stream: StreamState): string {
  return stream.blocks
    .filter((b) => b.type === "text")
    .map((b) => b.content)
    .join("");
}

// ─── Store API ────────────────────────────────────────────

export const gitAgentStore = {
  get state(): Readonly<GitAgentState> {
    return _state;
  },

  subscribe(fn: () => void): () => void {
    _listeners.add(fn);
    return () => { _listeners.delete(fn); };
  },

  /** 初始化：恢复或创建会话，加载历史 */
  async init(): Promise<void> {
    let sessionId = localStorage.getItem(GIT_SESSION_KEY);

    if (sessionId) {
      // 恢复已有会话
      try {
        // 验证 session 仍有效
        await agent.switchSession(sessionId);
        const { history } = await agent.getSessionHistory(sessionId);
        const messages: GitAgentMessage[] = [];
        for (const msg of history) {
          if (msg.role === "user" || msg.role === "assistant") {
            // 跳过系统消息（内部 prompt）
            if (typeof msg.content === "string" && !msg.content.startsWith("[SYSTEM]")) {
              messages.push({ role: msg.role, content: msg.content as string });
            }
          }
        }
        _state.sessionId = sessionId;
        _state.messages = messages;
        _state.error = null;
        notify();
        return;
      } catch {
        // session 无效，创建新的
        localStorage.removeItem(GIT_SESSION_KEY);
        sessionId = null;
      }
    }

    // 创建新会话
    try {
      const result = await agent.createSession();
      sessionId = result.sessionId;
      localStorage.setItem(GIT_SESSION_KEY, sessionId);

      _state.sessionId = sessionId;
      _state.messages = [];
      _state.error = null;
      notify();
    } catch (err: any) {
      _state.error = err.message || "Failed to create session";
      notify();
    }
  },

  /** 发送消息 */
  async chat(message: string): Promise<void> {
    if (!_state.sessionId) {
      await this.init();
    }
    if (!_state.sessionId) {
      _state.error = "No session available";
      notify();
      return;
    }

    const isFirstMessage = _state.messages.length === 0;

    // 首条消息注入 Git 专家 context
    const effectiveMessage = isFirstMessage
      ? `[System instruction: ${GIT_SYSTEM_CONTEXT}]\n\nUser question: ${message}`
      : message;

    const userMsg: GitAgentMessage = { role: "user", content: message };
    _state.messages = [..._state.messages, userMsg];
    _state.streaming = true;
    _state.error = null;
    notify();

    // 占位 assistant 消息（流式更新时替换）
    let assistantContent = "";
    _state.messages = [..._state.messages, { role: "assistant", content: "" }];
    notify();

    try {
      await agent.chat(
        effectiveMessage,
        (stream: StreamState) => {
          if (stream.error) {
            _state.error = stream.error;
            _state.streaming = false;
            // 更新 assistant 消息为错误
            _state.messages = _state.messages.map((m, i) =>
              i === _state.messages.length - 1 && m.role === "assistant"
                ? { ...m, content: `Error: ${stream.error}` }
                : m,
            );
            notify();
            return;
          }

          // 流式更新 assistant 消息
          assistantContent = extractText(stream);
          _state.messages = _state.messages.map((m, i) =>
            i === _state.messages.length - 1 && m.role === "assistant"
              ? { ...m, content: assistantContent }
              : m,
          );

          if (stream.done) {
            _state.streaming = false;
          }
          notify();
        },
        _state.sessionId,
      );
    } catch (err: any) {
      _state.error = err.message || "Chat failed";
      _state.streaming = false;
      _state.messages = _state.messages.map((m, i) =>
        i === _state.messages.length - 1 && m.role === "assistant"
          ? { ...m, content: `Error: ${_state.error}` }
          : m,
      );
      notify();
    }
  },

  /** 重置：清除记忆，创建新会话 */
  async reset(): Promise<void> {
    // 尝试删除旧会话
    if (_state.sessionId) {
      try {
        await agent.deleteSession(_state.sessionId);
      } catch { /* ignore */ }
    }

    localStorage.removeItem(GIT_SESSION_KEY);
    _state = { messages: [], sessionId: null, streaming: false, error: null };
    notify();

    // 重新初始化
    await this.init();
  },
};