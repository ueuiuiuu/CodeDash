// ============================================================
// 共享类型定义 — 全局可见
// ============================================================

// --- 项目类型 ---
// learn：全局单例的知识库项目（题库 + 资料目录），只在 Learn 模式下出现
export type ProjectType = "standard" | "info" | "clean" | "learn";

export type ProjectConfig = {
  type: ProjectType;
  metadata?: {
    /** Info 项目的向量化模型配置 */
    vectorizationModel?: "local" | "external" | "none";
  };
};

// --- 多模态内容块 ---
export type ContentPart =
  | { type: "text"; text: string }
  | { type: "image_url"; image_url: { url: string; detail?: "low" | "high" | "auto" } }
  /**
   * Files API 上传后的图片引用。
   *
   * 与 image_url 的区别：file_id 指向服务端已存的文件，单图可到 64 MiB，
   * 且不计入请求体的 48 MiB 内联上限；image_url 则是内联 base64 或外链。
   */
  | { type: "file"; file_id: string };

/**
 * 一条待发送的图片附件（已上传，只有引用信息）。
 *
 * 不携带本地路径与预览图：那些属于 UI 状态，一旦跨进程传输就会把
 * base64 塞进 JSON-RPC，白白放大 stdio 流量。
 */
export type ChatImageRef = {
  fileId: string;
  /** 仅用于展示与追踪；API 不接受 file_id + filename 同时出现 */
  filename?: string;
};

/**
 * 从 Message.content 提取纯文本。
 * 用于 token 计数、日志、embedding 等非 LLM 场景。
 */
export function contentToStr(content: string | ContentPart[]): string {
  if (typeof content === "string") return content;
  return content.filter((p) => p.type === "text").map((p) => p.text).join("\n");
}

// --- LLM 消息 ---
export type Message = {
  role: "system" | "user" | "assistant" | "tool";
  /** 支持纯文本或多模态内容数组（用于携带截图的 tool 消息） */
  content: string | ContentPart[];
  tool_calls?: ToolCall[];
  tool_call_id?: string;
  /** DeepSeek / OpenAI 思考模式：必须回传给 API */
  reasoning_content?: string;
};

export type ToolCall = {
  id: string;
  type: "function";
  function: {
    name: string;
    arguments: string;
  };
};

// --- Turn (Agent 一轮交互) ---
export type Turn = {
  id: string;
  timestamp: number;
  messages: Message[];
  taskId?: string;
  indexed: boolean;
  fileChanges?: string[];
  /** 异步压缩的 turn 摘要（由 IndexerAgent 在 turn 完成后生成，用于 warm 层注入） */
  compressedContent?: string;
};

// --- Task (多个 turn 构成的完整任务) ---
export type Task = {
  taskId: string;
  sessionId: string;
  turnRange: { start: number; end: number };
  summary: string;
  keyDecisions: string[];
  keyFiles: string[];
  completionSignal: string;
  embedding?: Float32Array;
  createdAt: number;
};

// --- 双层召回结果 ---
export type RankedMemory = {
  score: number;
  task?: Task;
  turns: Turn[];
  snippet: string;
};

// --- 工具系统 ---
export type JSONSchema = {
  type: string;
  properties?: Record<string, unknown>;
  required?: string[];
  [key: string]: unknown;
};

export type ToolProgressCallback = (event: { filePath: string; preview: string }) => void;

export type ToolDef = {
  name: string;
  description: string;
  parameters: JSONSchema;
  execute: (args: Record<string, unknown>, options?: { onProgress?: ToolProgressCallback }) => Promise<ToolResult>;
  requiresApproval: boolean;
  dependencies?: string[];
};

export type ToolDiff = {
  file_path: string;
  line_start: number;
  old_lines: string[];
  new_lines: string[];
  /** 原始文件内容备份，用于 undo 回退整文件 */
  revert?: { original_content: string };
};

/** 子Agent 探索过程的单步记录，仅 subagent_explore 工具产出 */
export type SubAgentTrace = {
  type: "thinking" | "tool_call" | "tool_result";
  content?: string;        // thinking 文本 或 tool 结果摘要
  toolName?: string;       // 工具名称 (tool_call / tool_result)
  toolArgs?: string;       // 工具参数摘要 (tool_call)
  toolStatus?: "completed" | "error";  // 工具执行结果 (tool_result)
};

export type ToolResult = {
  success: boolean;
  output: string;
  error?: string;
  diff?: ToolDiff;
  /** Computer Use: base64 编码的截图数据（PNG），由 ComputerScreenshot 产出 */
  image?: string;
  /** Computer Use: 截图格式（如 "png"） */
  imageFormat?: string;
  /** 子Agent 探索过程记录（subagent_explore 工具） */
  trace?: SubAgentTrace[];
};

// --- IPC / JSON-RPC ---
export type JsonRpcRequest = {
  jsonrpc: "2.0";
  method: string;
  params?: unknown;
  id: string | number | null;
};

export type JsonRpcResponse = {
  jsonrpc: "2.0";
  result?: unknown;
  error?: { code: number; message: string };
  id: string | number | null;
};

export type JsonRpcNotification = {
  jsonrpc: "2.0";
  method: string;
  params?: unknown;
};

// --- Session 状态机 ---
export type SessionState = "idle" | "thinking" | "executing_tools" | "done";

/**
 * 会话来源。
 *
 *   chat —— 用户自己跟 AI 对话产生的会话（默认值）
 *   eval —— 评测控制台跑数据集/任务时由程序创建的会话
 *
 * 为什么要记这个：两者的生命周期和用途完全不同。用户的对话属于"我的工作区"，
 * 评测跑出来的会话属于"某次跑批的结果"。混在同一个列表里，用户既分不清哪条是
 * 自己聊的、哪条是机器跑的，也没法对"我的会话"做整体操作。所以列表默认只列 chat，
 * eval 会话到 Langfuse 控制台的追踪/会话集里看。
 *
 * 老会话文件里没有这个字段，读出来按 chat 处理（见 listSessions）。
 */
export type SessionOrigin = "chat" | "eval";

export type Session = {
  id: string;
  state: SessionState;
  turns: Turn[];
  tasks: Task[];
  workspaceRoot?: string;
  title?: string;
  /** 这个会话是谁建的：用户对话(chat)还是评测跑批(eval) */
  origin?: SessionOrigin;
  createdAt: number;
  updatedAt: number;
  /** 压缩模式: async=分层+后台摘要+四级级联, sync=全Hot+90%阻塞压缩, manual=手动(滑动窗口+save_memory+项目记忆) */
  compressionMode?: "async" | "sync" | "manual";
  /** 上次运行时的上下文 token 估算（持久化供 UI 显示） */
  lastCtxTokens?: number;
  /**
   * 同步模式的阻塞压缩产物：一段覆盖 turns 前 ctxSummaryTurns 轮的摘要。
   *
   * 为什么必须持久化：同步模式的消息就是"轮次原文全量拼接"，压缩只在当前这一轮的
   * messages 数组里生效。不写回会话的话，下一轮 buildMessages 又拿到同一份全量轮次，
   * 于是每一轮都要重新压一遍（每轮多一次 LLM 调用），而且消息数组的形状每轮都变，
   * 前缀缓存彻底失效。写回之后，摘要就成了新的稳定前缀，只在下次越过阈值时才更新。
   */
  ctxSummary?: string;
  /** ctxSummary 覆盖了 turns 里的前多少轮（被摘要替代的那些轮次不再注入原文） */
  ctxSummaryTurns?: number;
};

// --- 流事件 ---
export type StreamEvent =
  | { type: "thinking_start" }
  | { type: "thinking_delta"; content: string }
  | { type: "thinking_end" }
  | { type: "text_delta"; content: string }
  | { type: "tool_call"; call: ToolCall }
  | { type: "tool_executing" }
  | { type: "tool_result"; result: ToolResult; callId: string }
  | { type: "tool_progress"; callId: string; filePath: string; preview: string }
  | { type: "planning" }
  | { type: "approval_needed"; toolName: string; toolId: string; arguments: string }
  | { type: "steer_applied"; content: string }
  | { type: "queue_status"; items: Array<{ id: string; message: string }>; active: boolean }
  | { type: "recalling" }
  | { type: "context_ready" }
  | { type: "indexing_status"; phase: IndexingStatus["phase"] }
  | { type: "done" }
  | { type: "error"; message: string }
  | { type: "plan_generated"; plan: import("./plan/types.js").PlanFile; rawContent: string }
  | { type: "plan_step_update"; plan: import("./plan/types.js").PlanFile }
  | { type: "plan_complete"; plan: import("./plan/types.js").PlanFile }
  | { type: "todo_update"; todos: import("./plan/types.js").TodoItem[] }
  | { type: "subagent_start"; callId: string; prompt: string }
  | { type: "subagent_delta"; callId: string; trace: SubAgentTrace }
  | { type: "subagent_text"; callId: string; content: string }
  | { type: "subagent_end"; callId: string; conclusion: string };

// --- 索引状态事件 (异步，不在 StreamEvent 内) ---
export type IndexingStatus = {
  phase: "boundary_check" | "llm_detect" | "summarizing" | "embedding" | "done";
};