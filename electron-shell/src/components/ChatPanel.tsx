import { useState, useRef, useEffect, useLayoutEffect, useCallback, useMemo, Fragment, type ClipboardEvent } from "react";
import { flushSync } from "react-dom";
import {
  agent,
  onLLMRequestBody,
  type StreamState,
  type StreamBlock,
  type ToolCallState,
  type ToolDiff,
  type QueuedItem,
  type TodoItem,
  type ChainState,
  type ChainTask,
  getModels,
  getActiveModel,
  setActiveModel,
  syncActiveModelConfig,
  type ModelConfig,
  type AgentMode,
  subscribeAsks,
  bindAskEvents,
  type PendingAsk,
  type AskAnswer,
} from "../store/agent";
import { useT } from "../i18n";
import MarkdownView from "./MarkdownView";
import FileChangeBar, { type FileChangeItem } from "./FileChangeBar";
import { hasPlanStructure } from "./PlanMessageCard";
import ChatOverviewBar from "./ChatOverviewBar";
import ChainPanel from "./ChainPanel";
import ExploreCard from "./ExploreCard";
import PreviewPanel from "./PreviewPanel";
import PlanTodos from "./PlanTodos";
import { editorStore } from "../store/editor";
import { notifyTaskComplete } from "../utils/notifications";
import { rbacStore } from "../store/rbac";
import { learnStore } from "../store/learn";
import { parseSuggested, stripSuggested } from "../utils/suggested";

// ---- 聊天消息类型 ----

type ChatMessage = {
  role: "user" | "assistant" | "error";
  blocks: StreamBlock[];
  hidden?: boolean;
  /**
   * 一轮问答的稳定标识：同一次发送的 user 消息与 assistant 占位共用同一个 id。
   *
   * 为什么需要：流式回调过去用「发送时的数组下标」去找 assistant 占位。
   * 但下标会漂移 —— LRU 裁剪、切会话时缓存恢复、历史晚到写回都会改变数组长度，
   * 于是答案被写进上一条回答的槽位，表现为「我发的消息在最下面，答案答在上面的旧回答里」。
   * 改成按 id 定位后，数组怎么裁剪都不会认错槽位。
   */
  turnId?: string;
  /**
   * 用户消息附带的图片（仅用于展示）。
   *
   * 发送时带 dataUrl 显示缩略图；从历史恢复时只能拿到 file_id，
   * 没有 dataUrl 就退化成文件名芯片（Files API 不提供原图下载）。
   */
  images?: Array<{ name: string; dataUrl?: string; previewUrl?: string }>;
};

/** 待发送的图片附件：先占位（uploading），上传成功后补上 fileId */
type ImageAttachment = {
  /** 本地唯一 id，用于删除与回填结果 */
  id: string;
  path: string;
  name: string;
  size: number;
  /** 主进程生成的 96px 缩略图 */
  dataUrl: string;
  /** 960px 预览图，点开灯箱时用 */
  previewUrl: string;
  /** Files API 返回的引用；上传成功前为空 */
  fileId?: string;
  uploading: boolean;
  error?: string;
};

/** 生成一轮对话的唯一 id */
function newTurnId(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

type Props = {
  currentSessionId?: string;
  workspaceRoot?: string;
  onSelectSession?: (id: string) => void;
  onRefreshTree?: () => void;
  onOpenDiff?: (diff: ToolDiff) => void;
  onBrowserNavigate?: (url: string) => void;
  pendingInput?: string | null;
  onClearPending?: () => void;
  pendingFullMessage?: string | null;
  onClearFullMessage?: () => void;
  pendingAutoSend?: string | null;
  onClearAutoSend?: () => void;
  browserFollow?: boolean;
  /**
   * 初始对话模式。learn 项目传 "study"；Langfuse 控制台助手传 "langfuse"；
   * 其它项目不传，默认 "agent"。只作为初始值，用户仍可在底部模式菜单里切换
   * （modeLock 为 true 时不可切换）。
   */
  defaultMode?: AgentMode;
  /**
   * 锁死模式：底部只显示当前模式，不给切菜单。
   * 给 Langfuse 控制台的助手用 —— 它有专用的工具面与 system prompt，
   * 切到 agent/plan 会让它变成另一个东西（详情见 store/agent.ts 的 AgentMode 注释）。
   */
  modeLock?: boolean;
};

// ---- 工具名称 → 标签 ----

const TOOL_LABEL_KEYS: Record<string, string> = {
  Bash: "chat.tool.Bash",
  ReadFile: "chat.tool.ReadFile",
  EditFile: "chat.tool.EditFile",
  WriteFile: "chat.tool.WriteFile",
  Glob: "chat.tool.Glob",
  Grep: "chat.tool.Grep",
  WebFetch: "chat.tool.WebFetch",
  web_search: "chat.tool.web_search",
  web_read_page: "chat.tool.web_read_page",
};

function toolLabel(name: string, t: ReturnType<typeof useT>): string {
  const key = TOOL_LABEL_KEYS[name];
  return key ? t(key) : name;
}

// ---- 思考强度（DeepSeek 思考模式）----

type ThinkingEffort = "off" | "low" | "high" | "max";

/** 下拉里的顺序：关闭 → 低 → 高 → 最高。官方 minimal/medium/xhigh 会映射到这三档，不重复列出 */
const THINKING_EFFORTS: ThinkingEffort[] = ["off", "low", "high", "max"];

/** 用户上次选择的档位；agent-core 重启后会回到默认值，靠这个把选择重新推过去 */
const THINKING_STORAGE_KEY = "udash_thinking_effort";

function loadThinkingEffort(): ThinkingEffort {
  try {
    const raw = localStorage.getItem(THINKING_STORAGE_KEY);
    if (raw === "off" || raw === "low" || raw === "high" || raw === "max") return raw;
  } catch {
    /* localStorage 不可用时退回默认值 */
  }
  // 默认 high：与 DeepSeek 服务端默认值一致，升级后行为不变
  return "high";
}

/** 读取一个 "1"/"0" 形式的 localStorage 开关；读不到或异常时按关闭处理 */
function readBoolSetting(key: string): boolean {
  try {
    return localStorage.getItem(key) === "1";
  } catch {
    return false;
  }
}

// ---- 模式元信息（下拉菜单与切换按钮共用） ----

const MODE_META: Record<AgentMode, { icon: string; label: string; desc: string }> = {
  agent: { icon: "⚡", label: "Agent", desc: "Execute with full access" },
  plan: { icon: "🧠", label: "Plan", desc: "Read-only planning" },
  chain: { icon: "🔗", label: "Chain", desc: "Sequential tasks" },
  study: { icon: "📚", label: "Study", desc: "Learn bank tutor" },
  langfuse: { icon: "✦", label: "Console", desc: "Langfuse console assistant" },
};
/**
 * 常规聊天能切换的模式。
 *
 * langfuse 刻意不在这个列表里：它只在 Langfuse 控制台的助手窗口使用，且被那个窗口锁死
 * （见 modeLock）。放进菜单等于给用户一个「把 Agent 变成什么都干不了」的开关。
 */
const MODE_ORDER: AgentMode[] = ["agent", "plan", "chain", "study"];

/** 从 tool arguments 中提取一句话描述 */
function toolSummary(name: string, args: string): string {
  try {
    const p = JSON.parse(args);
    if (p.description) return p.description;
    if (p.title) return String(p.title);
    if (p.question) return String(p.question);
    if (p.command) return `$ ${p.command}`;
    if (p.file_path) return p.file_path;
    if (p.path) return p.path;
    if (p.pattern) return `"${p.pattern}"`;
    if (p.glob_pattern) return `"${p.glob_pattern}"`;
  } catch {
    /* ignore */
  }
  return "";
}

// ---- 子组件：Diff 展示 (EditFile 结果) ----

function DiffView({ diff }: { diff: ToolDiff }) {
  const { file_path, line_start, old_lines, new_lines } = diff;

  const rows: { kind: "context" | "removed" | "added"; num: number | null; text: string }[] = [];
  let oi = 0;
  let ni = 0;
  let ln = line_start;

  while (oi < old_lines.length || ni < new_lines.length) {
    const ol = old_lines[oi];
    const nl = new_lines[ni];

    if (ol !== undefined && nl !== undefined && ol === nl) {
      rows.push({ kind: "context", num: ln, text: ol });
      oi++;
      ni++;
      ln++;
    } else {
      if (ol !== undefined && (nl === undefined || ol !== nl)) {
        rows.push({ kind: "removed", num: ln, text: ol });
        oi++;
        ln++;
      }
      if (nl !== undefined && (ol === undefined || ol !== nl)) {
        rows.push({ kind: "added", num: null, text: nl });
        ni++;
      }
    }
  }

  return (
    <div className="diff-block">
      <div className="diff-header">
        {file_path} <span className="diff-range">L{line_start}</span>
      </div>
      <div className="diff-lines">
        {rows.map((r, i) => (
          <div key={i} className={`diff-line ${r.kind}`}>
            <span className="diff-num">
              {r.kind === "removed" ? r.num : r.kind === "context" ? r.num : ""}
            </span>
            <span className="diff-prefix">
              {r.kind === "removed" ? "-" : r.kind === "added" ? "+" : " "}
            </span>
            <span className="diff-text">{r.text}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

// ---- 子组件：工具行（结果内联展示） ----
// pending/running: 仅显示状态行
// completed/error: 结果直接内联展示（可通过 Settings 控制默认展开/收起）
function ToolCallLine({ tc }: { tc: ToolCallState }) {
  const t = useT();
  const [collapsed, setCollapsed] = useState(() => {
    return localStorage.getItem("udash_tool_output_expanded") === "0";
  });
  const done = tc.status === "completed" || tc.status === "error";

  const icon =
    tc.status === "completed"
      ? "✓"
      : tc.status === "error"
        ? "✗"
        : tc.status === "running"
          ? "⟳"
          : "○";
  const summary = toolSummary(tc.name, tc.arguments);
  const hasDiff = tc.result?.diff != null;
  const resultText = tc.result?.output || tc.result?.error || "";

  return (
    <div className={`tl-line ${tc.status}`}>
      <div
        className="tl-header"
        onClick={() => done && setCollapsed(!collapsed)}
      >
        <span className="tl-icon">{icon}</span>
        <span className="tl-name">{toolLabel(tc.name, t)}</span>
        {summary && <span className="tl-arg">{summary}</span>}
        {done && <span className="tl-toggle">{collapsed ? "▸" : "▾"}</span>}
      </div>

      {done && !collapsed && (
        <div className="tl-result" onClick={(e) => e.stopPropagation()}>
          {hasDiff ? (
            <DiffView diff={tc.result!.diff!} />
          ) : (
            resultText.slice(0, 500)
          )}
        </div>
      )}

      {/* 工具执行中实时预览（EditFile 写入后立即显示） */}
      {!done && tc.preview && (
        <div
          className="tl-result"
          style={{ opacity: 0.85, borderLeft: "2px solid var(--accent)", paddingLeft: 8, maxHeight: 200, overflow: "auto" }}
        >
          <pre style={{ margin: 0, fontSize: 11, whiteSpace: "pre-wrap", wordBreak: "break-all", fontFamily: "monospace" }}>
            {tc.preview}
          </pre>
        </div>
      )}
    </div>
  );
}

// ---- 子组件：Thought（可折叠推理） ----
// isLatest=true 时自动展开，变为 false 时自动收起。
// 用户手动点击后会记住选择，直到 isLatest 再次变化。
function ThoughtBlock({ content, isLatest }: { content: string; isLatest: boolean }) {
  const [open, setOpen] = useState(isLatest);
  const [manualOverride, setManualOverride] = useState(false);

  useEffect(() => {
    // isLatest 变化时重置：跟随自动行为，清除手动标记
    setOpen(isLatest);
    setManualOverride(false);
  }, [isLatest]);

  const handleToggle = () => {
    setOpen((prev) => !prev);
    setManualOverride(true);
  };

  const preview = content.slice(0, 150).replace(/\n/g, " ");

  return (
    <div className="thought-block">
      <div className="thought-header" onClick={handleToggle}>
        <span className="thought-toggle">{open ? "▼" : "▶"}</span>
        <span className="thought-label">Thought</span>
        <span className="thought-preview" title={content.slice(0, 500)}>{preview}</span>
      </div>
      {open && <div className="thought-body">{content}</div>}
    </div>
  );
}

// ---- 子组件：流式状态指示器 ----

function StreamIndicator({ state }: { state: StreamState }) {
  const t = useT();
  if (state.done || state.error) return null;

  // Show indicator during active phases even when text output exists
  const isActivePhase = state.status === "executing" || state.status === "planning";
  const hasText = state.blocks.some((b) => b.type === "text" && b.content);
  if (hasText && !isActivePhase) return null;

  let hint: string;
  if (state.status === "recalling") hint = t("chat.recalling");
  else if (state.status === "awaiting_approval") hint = "Awaiting approval...";
  else if (state.status === "executing") hint = "Executing...";
  else if (state.status === "planning") hint = "Planning next moves...";
  else hint = "Thinking...";

  return (
    <div className="stream-hint">
      <span className="dot-pulse" />
      <span className="hint-text">{hint}</span>
    </div>
  );
}

// ---- 子组件：审批卡片 ----

function ApprovalCard({
  pending,
  onApprove,
  onReject,
  approving,
}: {
  pending: { toolName: string; toolId: string; arguments: string };
  onApprove: () => void;
  onReject: () => void;
  approving: boolean;
}) {
  const t = useT();
  return (
    <div className="approval-card">
      <div className="approval-header">
        <span className="approval-icon">&#9888;</span>
        <span>{t("chat.approveTools")}</span>
      </div>
      <div className="approval-tool-name">
        {toolLabel(pending.toolName, t)}
      </div>
      <div className="approval-args">
        {toolSummary(pending.toolName, pending.arguments)}
      </div>
      <div className="approval-actions">
        <button
          className="approval-btn approve"
          onClick={onApprove}
          disabled={approving}
        >
          {approving ? "..." : "批准"}
        </button>
        <button
          className="approval-btn reject"
          onClick={onReject}
          disabled={approving}
        >
          拒绝
        </button>
      </div>
    </div>
  );
}

// ---- 子组件：ask_user 交互式提问卡片 ----

function AskCard({ ask }: { ask: PendingAsk }) {
  const [selected, setSelected] = useState<Record<string, string[]>>({});
  const [others, setOthers] = useState<Record<string, string>>({});
  const [texts, setTexts] = useState<Record<string, string>>({});
  const [submitting, setSubmitting] = useState(false);

  const toggle = (q: PendingAsk["questions"][number], optId: string) => {
    setSelected((prev) => {
      const cur = prev[q.id] ?? [];
      if (q.type === "multi") {
        return {
          ...prev,
          [q.id]: cur.includes(optId) ? cur.filter((x) => x !== optId) : [...cur, optId],
        };
      }
      // 单选：再点一次取消
      return { ...prev, [q.id]: cur.includes(optId) ? [] : [optId] };
    });
  };

  const finish = async (answers: AskAnswer[]) => {
    setSubmitting(true);
    try {
      await agent.answerAsk(ask.requestId, answers);
    } finally {
      setSubmitting(false);
    }
  };

  const submit = () =>
    finish(
      ask.questions.map((q) =>
        q.type === "text"
          ? { id: q.id, text: texts[q.id] ?? "" }
          : {
              id: q.id,
              selected: selected[q.id] ?? [],
              text: q.allowOther ? others[q.id] ?? "" : "",
            },
      ),
    );

  return (
    <div className="ask-card">
      <div className="ask-header">
        <span className="ask-icon">?</span>
        <span className="ask-title">{ask.title}</span>
        <span className="ask-sub">Agent 在等你确认</span>
      </div>
      {ask.questions.map((q) => {
        const cur = selected[q.id] ?? [];
        const otherVal = others[q.id] ?? "";
        return (
          <div key={q.id} className="ask-question">
            <div className="ask-q-head">
              <span className="ask-q-tag">{q.header}</span>
              <span className="ask-q-text">{q.question}</span>
              {q.type === "multi" && <span className="ask-q-hint">可多选</span>}
            </div>
            {q.type !== "text" && (
              <div className="ask-options">
                {q.options.map((o) => {
                  const active = cur.includes(o.id);
                  return (
                    <button
                      key={o.id}
                      className={`ask-option${active ? " active" : ""}`}
                      onClick={() => toggle(q, o.id)}
                      title={o.description ?? ""}
                    >
                      <span className="ask-option-mark">{active ? "✓" : ""}</span>
                      <span className="ask-option-label">{o.label}</span>
                      {o.description && <span className="ask-option-desc">{o.description}</span>}
                    </button>
                  );
                })}
              </div>
            )}
            {(q.type === "text" || q.allowOther) && (
              <textarea
                className="ask-input"
                rows={q.type === "text" ? 2 : 1}
                placeholder={q.placeholder}
                value={q.type === "text" ? texts[q.id] ?? "" : otherVal}
                onChange={(e) => {
                  const v = e.target.value;
                  if (q.type === "text") setTexts((p) => ({ ...p, [q.id]: v }));
                  else setOthers((p) => ({ ...p, [q.id]: v }));
                }}
              />
            )}
          </div>
        );
      })}
      <div className="ask-actions">
        <button className="ask-btn primary" onClick={submit} disabled={submitting}>
          {submitting ? "提交中…" : "提交回答"}
        </button>
        <button className="ask-btn" onClick={() => finish([])} disabled={submitting}>
          跳过（由 Agent 决定）
        </button>
      </div>
    </div>
  );
}

// ---- LRU 内存裁剪：防止渲染进程 OOM ----
const MAX_CACHED_SESSIONS = 5;
function trimMessages(msgs: ChatMessage[], maxMessagesMemory: number): ChatMessage[] {
  if (msgs.length <= maxMessagesMemory) return msgs;
  return msgs.slice(msgs.length - maxMessagesMemory);
}

export default function ChatPanel({ currentSessionId, workspaceRoot, onSelectSession, onRefreshTree, onOpenDiff, onBrowserNavigate, pendingInput, onClearPending, pendingFullMessage, onClearFullMessage, pendingAutoSend, onClearAutoSend, browserFollow, defaultMode, modeLock }: Props) {
  const t = useT();
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  /**
   * messages 的最新快照。
   *
   * 为什么需要：handleSend / handleExecutePlan 要按「当前消息条数」推算 assistant 占位的
   * 兜底下标，但它们不能把 messages 放进依赖（流式期间每帧都在变，会导致回调不断重建）。
   * 只读闭包里的 messages 会拿到过期长度 —— 例如连着点两次推荐问答，第二次发送时
   * 闭包里的条数还是上一轮结束时的值，占位下标就会指到上一条回答，
   * 表现为「我发出的消息在最下面，答案答在上面的旧回答里」。
   *
   * 双重保险：本轮 assistant 占位带 turnId（主定位手段），这里再保证条数快照是最新的。
   */
  const messagesRef = useRef<ChatMessage[]>(messages);
  messagesRef.current = messages;
  // per-session 消息缓存：切换 session 时保留运行中 session 的 UI 状态
  const sessionMessagesCache = useRef<Map<string, { messages: ChatMessage[]; stream: StreamState | null; sending: boolean; ctxUsage: { currentTokens: number; maxTokens: number } | null }>>(new Map());
  const streamRef = useRef<StreamState | null>(null);
  const sendingRef = useRef(false);
  const ctxMaxTokensRef = useRef(128000); // 初始化时从 config/get 获取，默认 128k
  useEffect(() => { agent.getConfig().then((c: any) => { if (c?.context?.maxTokens) ctxMaxTokensRef.current = c.context.maxTokens; }).catch(() => {}); }, []);
  // ask_user 的提问卡片：绑定一次 IPC，并订阅待作答列表
  useEffect(() => {
    bindAskEvents();
    return subscribeAsks(setPendingAsks);
  }, []);
  // 追踪上一次的 sessionId，用于切换时保存旧 session 的消息
  const prevSessionIdRef = useRef<string | undefined>(currentSessionId);
  const [input, setInput] = useState("");
  const [sending, setSending] = useState(false);
  const [isActive, setIsActive] = useState(false);
  // 只有当前 session 活跃时才触发 chooseMode，不受其他 session 影响
  const currentSessionActive = useMemo(() => {
    return currentSessionId ? agent.isSessionActiveSync(currentSessionId) : false;
  }, [currentSessionId, isActive]);

  // 追踪当前显示的 sessionId，用于流回调中过滤非当前 session 的事件
  const displayedSessionIdRef = useRef(currentSessionId);
  useEffect(() => {
    displayedSessionIdRef.current = currentSessionId;
  }, [currentSessionId]);

  // —— 语音录制（流式） ——
  const [voiceRecording, setVoiceRecording] = useState(false);
  const [voiceFlashing, setVoiceFlashing] = useState(false);
  const voiceChunksRef = useRef<Float32Array[]>([]);
  const voiceCtxRef = useRef<AudioContext | null>(null);
  const voiceStreamRef = useRef<MediaStream | null>(null);
  const voiceRateRef = useRef(16000);
  const voiceLastPartialRef = useRef("");
  const sttUnsubRef = useRef<(() => void) | null>(null);
  const flushTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const [queuedItems, setQueuedItems] = useState<QueuedItem[]>([]);
  const [pendingAsks, setPendingAsks] = useState<PendingAsk[]>([]);
  const [currentStream, setCurrentStream] = useState<StreamState | null>(null);
  const [approving, setApproving] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [chooseMode, setChooseMode] = useState(false);
  const [indexingPhase, setIndexingPhase] = useState<string>("");
  const [agentMode, setAgentMode] = useState<AgentMode>(defaultMode ?? "agent");
  // 记录实际用于执行 plan 的模式，区分用户手动切换 vs 内部执行

  // —— @mention 插件弹出 ——
  const [mentionOpen, setMentionOpen] = useState(false);
  const [mentionPlugins, setMentionPlugins] = useState<Array<{ name: string; description: string }>>([]);
  const [mentionFilter, setMentionFilter] = useState("");
  const [mentionPos, setMentionPos] = useState({ x: 0, y: 0 });
  const mentionTextareaRef = useRef<HTMLTextAreaElement | null>(null);

  // 加载 MCP 插件列表
  const loadMentionPlugins = useCallback(async () => {
    try {
      const result = await agent.request("mcp/list", {}) as any;
      if (result?.plugins) setMentionPlugins(result.plugins);
    } catch { /* agent-core not ready */ }
  }, []);

  // 处理 @mention 选择
  const handleMentionSelect = useCallback((pluginName: string) => {
    const textarea = mentionTextareaRef.current;
    if (!textarea) return;
    const cursorPos = textarea.selectionStart;
    // 找到光标前最后一个 @
    const textBefore = input.substring(0, cursorPos);
    const atIdx = textBefore.lastIndexOf("@");
    if (atIdx >= 0) {
      const beforeAt = input.substring(0, atIdx);
      const afterAt = input.substring(cursorPos);
      const newInput = beforeAt + "@" + pluginName + " " + afterAt;
      setInput(newInput);
    }
    setMentionOpen(false);
    textarea.focus();
  }, [input]);

  // 输入变化处理（检测 @mention）
  const handleInputChange = useCallback((e: React.ChangeEvent<HTMLTextAreaElement>) => {
    const val = e.target.value;
    setInput(val);
    mentionTextareaRef.current = e.target;

    // 检测是否刚输入了 @
    const cursorPos = e.target.selectionStart;
    const textBefore = val.substring(0, cursorPos);
    const atIdx = textBefore.lastIndexOf("@");
    if (atIdx >= 0) {
      // @ 后面的字符（可能是过滤词）
      const afterAt = textBefore.substring(atIdx + 1);
      // 如果 @ 后面包含空格，说明在输入普通文本，关闭弹出
      if (afterAt.includes(" ")) {
        setMentionOpen(false);
        return;
      }
      setMentionFilter(afterAt);
      // 计算弹出位置（大致在 @ 字符附近）
      const rect = e.target.getBoundingClientRect();
      const lineHeight = 18;
      const lines = textBefore.substring(0, atIdx).split("\n");
      const col = atIdx - textBefore.lastIndexOf("\n") - 1;
      setMentionPos({
        x: Math.min(col * 8, rect.width - 200),
        y: rect.height - 20,
      });
      // 加载插件列表并显示弹出
      if (!mentionOpen) {
        loadMentionPlugins();
      }
      setMentionOpen(true);
    } else {
      setMentionOpen(false);
    }
  }, [mentionOpen, loadMentionPlugins]);
  const executingPlanRef = useRef(false);
  // 流输出节流 ref，降低 chain 执行时的消息渲染频率
  const _streamThrottleRef = useRef(0);
  const [modeMenuOpen, setModeMenuOpen] = useState(false);
  // RBAC 角色选择
  const [selectedRoleId, setSelectedRoleId] = useState(() => rbacStore.getDefaultRoleId());
  const [roleMenuOpen, setRoleMenuOpen] = useState(false);
  // 监听 rbacStore 变化（当其他设置面板改了默认角色时同步更新）
  useEffect(() => {
    return rbacStore.subscribe((s) => {
      // 仅当默认角色变更且未被用户手动更改时同步
      if (s.defaultRoleId !== selectedRoleId) {
        setSelectedRoleId(s.defaultRoleId);
      }
    });
  }, [selectedRoleId]);
  const currentRoleRef = useRef(selectedRoleId);
  currentRoleRef.current = selectedRoleId;
  const [fileChanges, setFileChanges] = useState<FileChangeItem[]>([]);
  const [todos, setTodos] = useState<TodoItem[]>([]);
  const [expandedUserMsgs, setExpandedUserMsgs] = useState<Set<number>>(new Set());
  /** 展开的消息中被新消息 sticky 顶走的集合（需分离标题栏+正文） */
  const [pushedUserMsgs, setPushedUserMsgs] = useState<Set<number>>(new Set());
  /** 展开消息的可见底部边界（px，相对容器顶部），由下一条消息的屏幕位置决定 */
  const [stickyClipBottoms, setStickyClipBottoms] = useState<Map<number, number>>(new Map());
  // 浏览器导航跟随：已处理过的 tool call id 集合，避免重复导航
  const browserNavRef = useRef<Set<string>>(new Set());
  /** 渲染窗口大小：每页显示的 QA pair 数 */
  const [chatRenderWindowSize, setChatRenderWindowSize] = useState(() => {
    try {
      const raw = localStorage.getItem("udash_settings");
      return raw ? (JSON.parse(raw).chatRenderWindowSize ?? 8) : 8;
    } catch { return 8; }
  });
  /** 渲染进程内存中保留的最大消息数（LRU 裁剪） */
  const [maxMessagesMemory, setMaxMessagesMemory] = useState(() => {
    try {
      const raw = localStorage.getItem("udash_settings");
      return raw ? (JSON.parse(raw).maxMessagesMemory ?? 200) : 200;
    } catch { return 200; }
  });
  /** 当前页码：0 = 最新页，totalPages-1 = 最早页 */
  const [currentPage, setCurrentPage] = useState(0);
  /** 页面切换过渡中（模糊状态） */
  const [pageTransitioning, setPageTransitioning] = useState(false);
  /** renderItems 快照 ref，供 handleJumpToOverview 跨页跳转使用 */
  const renderItemsRef = useRef<Array<
    { type: "qa"; userIdx: number; assistantIdx?: number } | { type: "error"; idx: number }
  >>([]);
  /** overviewIdx → renderItems 索引 快照，供跨页跳转时计算目标页码 */
  const overviewToRenderIdxRef = useRef<number[]>([]);
  /** 当前页码快照，避免 handleJumpToOverview 的 stale closure */
  const currentPageRef = useRef(currentPage);
  useEffect(() => { currentPageRef.current = currentPage; });
  /** 跨页跳转后待滚动的目标 overviewIdx */
  const pendingJumpOverviewIdx = useRef<number | null>(null);
  /** 防止 scroll 闭包读到 stale 的 pageTransitioning */
  const pageTransitioningRef = useRef(false);
  useEffect(() => { pageTransitioningRef.current = pageTransitioning; });
  /** 自动翻页方向（非空时优先于 pendingJumpOverviewIdx） */
  const pendingAutoPageSwitch = useRef<"newer" | "older" | null>(null);
  /** 自动翻页冷却，防止 scroll 事件反复触发 */
  const lastAutoSwitchTimeRef = useRef(0);
  const [planData, setPlanData] = useState<{ title: string; status: string } | null>(null);
  const [executingPlan, setExecutingPlan] = useState(false);
  const [chainState, setChainState] = useState<ChainState | null>(null);
  const [executingChain, setExecutingChain] = useState(false);
  const [activeTab, setActiveTab] = useState<"chat" | "preview">("chat");
  const [copyMenuAsstIdx, setCopyMenuAsstIdx] = useState<number | null>(null);
  const [models, setModels] = useState<ModelConfig[]>([]);
  const [activeModel, setActiveModelState] = useState<string>("");
  const [modelMenuOpen, setModelMenuOpen] = useState(false);
  /** 思考强度：DeepSeek 思考模式。默认 high，与官方默认一致 */
  const [thinkingEffort, setThinkingEffort] = useState<ThinkingEffort>(loadThinkingEffort);
  const [thinkingMenuOpen, setThinkingMenuOpen] = useState(false);
  /** 待发送的图片附件（上传中 / 已上传 / 失败） */
  const [attachments, setAttachments] = useState<ImageAttachment[]>([]);
  const attachmentsRef = useRef<ImageAttachment[]>([]);
  /** 点击图片后打开的灯箱内容（dataURL） */
  const [previewImage, setPreviewImage] = useState<string | null>(null);
  /** 外观：模式选择器只显示图标（简洁） */
  const [compactModeSelect, setCompactModeSelect] = useState(
    () => readBoolSetting("udash_chat_compact_mode"),
  );
  /** 外观：左右分栏气泡布局（用户靠右、助手靠左） */
  const [bubbleLayout, setBubbleLayout] = useState(
    () => readBoolSetting("udash_chat_bubble_layout"),
  );
  const [ctxUsage, setCtxUsage] = useState<{ currentTokens: number; maxTokens: number } | null>(null);
  const todoAnchorIdx = useRef<number>(-1);
  const planMsgIndexRef = useRef<number>(-1);
  const chatEndRef = useRef<HTMLDivElement>(null);
  const chatMessagesRef = useRef<HTMLDivElement>(null);
  const [currentOverviewIdx, setCurrentOverviewIdx] = useState<number | null>(null);
  /** 鼠标在 bar 或预览面板上都算 hover，避免闪烁 */
  /** 预存的每个概览项在 .chat-messages 中的 scrollTop 值 */
  const overviewScrollTops = useRef<number[]>([]);

  /** 用户手动跳转后禁用自动滚底，直到滚回底部或发新消息才恢复 */
  const autoScrollPausedRef = useRef(false);
  /** 手动跳转后短时间内不触发"滚回底部"检测，防止 smooth 动画第一帧误判 */
  const jumpGuardTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const bottomModeRef = useRef<HTMLDivElement>(null);
  const modelDropdownRef = useRef<HTMLDivElement>(null);
  const thinkingDropdownRef = useRef<HTMLDivElement>(null);
  const onRefreshTreeRef = useRef(onRefreshTree);
  const maxMessagesMemoryRef = useRef(maxMessagesMemory);
  const agentModeRef = useRef(agentMode);
  useEffect(() => { maxMessagesMemoryRef.current = maxMessagesMemory; }, [maxMessagesMemory]);
  // LRU 裁剪：非发送中且消息超过上限时自动丢弃最旧消息，防止渲染进程 OOM
  useEffect(() => {
    if (messages.length > maxMessagesMemory && !sending) {
      setMessages((prev) => trimMessages(prev, maxMessagesMemory));
    }
  }, [messages.length, sending, maxMessagesMemory]);
  useEffect(() => { streamRef.current = currentStream; });
  useEffect(() => { sendingRef.current = sending; });
  // 调试模式：接收 LLM 请求体
  const [debugLLMBody, setDebugLLMBody] = useState<{ messages: any[]; tools: any[] } | null>(null);
  const [showDebugModal, setShowDebugModal] = useState(false);
  useEffect(() => {
    return onLLMRequestBody((body) => {
      setDebugLLMBody(body);
      setShowDebugModal(true);
    });
  }, []);
  useEffect(() => { agentModeRef.current = agentMode; }, [agentMode]);
  useEffect(() => {
    onRefreshTreeRef.current = onRefreshTree;
  });

  // 初始化模型列表
  useEffect(() => {
    const m = getModels();
    setModels(m);
    const active = getActiveModel();
    // active 指向已改名/删除的模型时回退到第一个：
    // 否则界面上没有模型、配置也永远推不上去（表现为"配了 key 却报未配置"）
    const selectedModel = (active ? m.find((mc) => mc.name === active) : undefined) ?? m[0] ?? null;
    if (selectedModel) {
      setActiveModelState(selectedModel.name);
      if (active !== selectedModel.name) setActiveModel(selectedModel.name);
      // 启动时立即推送模型配置到后端，确保 agent-core 使用正确的 API 地址和 Key
      syncActiveModelConfig().catch(() => {});
    }
  }, []);

  // 启动时把上次选择的思考强度推给后端：agent-core 重启后会回到默认值，
  // 这里补一次，保证界面上显示的档位和实际发出去的请求一致。
  useEffect(() => {
    agent.request("config/set", { reasoningEffort: thinkingEffort }).catch(() => {});
    // 只在挂载时同步一次；之后的变更走 applyThinkingEffort
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /**
   * 切换思考强度。
   *
   * 落三层：本组件状态（UI 立即响应）、localStorage（下次启动恢复）、
   * agent-core 的 config（真正影响请求体）。后两层失败不影响聊天，
   * 所以只吞掉错误不弹提示 —— 最常见的失败原因是 agent-core 尚未就绪。
   */
  const applyThinkingEffort = useCallback(async (level: ThinkingEffort) => {
    setThinkingEffort(level);
    setThinkingMenuOpen(false);
    try {
      localStorage.setItem(THINKING_STORAGE_KEY, level);
    } catch {
      /* 忽略：不影响本次会话 */
    }
    try {
      await agent.request("config/set", { reasoningEffort: level });
    } catch {
      /* agent-core 未就绪时静默失败 */
    }
  }, []);

  // 附件状态与 ref 同步：handleSend 是 useCallback，直接读 state 会拿到闭包里的旧值
  useEffect(() => {
    attachmentsRef.current = attachments;
  }, [attachments]);

  // 外观开关：设置页改完立刻生效（与 toolOutputExpanded 同一套事件约定）
  useEffect(() => {
    const reread = () => {
      setCompactModeSelect(readBoolSetting("udash_chat_compact_mode"));
      setBubbleLayout(readBoolSetting("udash_chat_bubble_layout"));
    };
    window.addEventListener("udash-setting-change", reread);
    return () => window.removeEventListener("udash-setting-change", reread);
  }, []);

  /**
   * 选择图片并上传到 Files API。
   *
   * 分两步呈现：先插入"上传中"的占位项（带本地缩略图，用户立刻有反馈），
   * 上传完成后再回填 file_id。失败的项保留在列表里并标红，而不是静默消失——
   * 否则用户会以为图已经加上了。
   */
  /**
   * 把一批"已经落到本地"的图片加入待发送列表并上传。
   *
   * 选图和粘贴走同一条路：两者最终都拿到本地路径，后续的上传 / 失败标记 / 删除
   * 逻辑完全一致，没必要写两份。
   */
  const addImageFiles = useCallback(
    async (
      picked: Array<{ path: string; name: string; size: number; dataUrl: string; previewUrl: string }>,
    ) => {
      if (picked.length === 0) return;

      const placeholders: ImageAttachment[] = picked.map((p) => ({
        id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
        path: p.path,
        name: p.name,
        size: p.size,
        dataUrl: p.dataUrl,
        previewUrl: p.previewUrl,
        uploading: true,
      }));
      setAttachments((prev) => [...prev, ...placeholders]);

      try {
        const res = (await agent.request("files/upload", {
          paths: placeholders.map((p) => p.path),
        })) as {
          results?: Array<{ path: string; file?: { id: string }; error?: string }>;
          error?: string;
        };

        // 服务端按入参顺序逐张回报，用下标对齐占位项（同名文件也不会串）
        const byIndex = new Map<number, { id?: string; error?: string }>();
        (res.results ?? []).forEach((r, i) => byIndex.set(i, { id: r.file?.id, error: r.error }));

        setAttachments((prev) =>
          prev.map((a) => {
            const idx = placeholders.findIndex((p) => p.id === a.id);
            if (idx < 0) return a;
            const r = byIndex.get(idx);
            const fileId = r?.id;
            return {
              ...a,
              uploading: false,
              fileId,
              error: fileId ? undefined : (r?.error ?? res.error ?? "上传失败"),
            };
          }),
        );
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        const ids = new Set(placeholders.map((p) => p.id));
        setAttachments((prev) =>
          prev.map((a) => (ids.has(a.id) ? { ...a, uploading: false, error: msg } : a)),
        );
      }
    },
    [],
  );

  const handlePickImages = useCallback(async () => {
    const picked = await window.udash?.pickImages?.();
    if (picked && picked.length > 0) await addImageFiles(picked);
  }, [addImageFiles]);

  /**
   * 粘贴图片（Ctrl+V）。
   *
   * 只有剪贴板里确实有图片时才接管默认行为——纯文本粘贴必须留给 textarea，
   * 否则用户在输入框里粘文字会失效。
   *
   * 剪贴板图片没有本地路径，先由主进程落成临时文件，再复用选图那条上传链路。
   */
  const handlePaste = useCallback(
    async (e: ClipboardEvent<HTMLTextAreaElement>) => {
      const items = Array.from(e.clipboardData?.items ?? []);
      // 从浏览器/截图工具复制时 type 是 image/*；
      // 从资源管理器直接复制文件时 type 可能为空，退回按扩展名判断。
      const imageFiles = items
        .filter((it) => it.kind === "file")
        .map((it) => it.getAsFile())
        .filter(
          (f): f is File =>
            !!f && (f.type.startsWith("image/") || /\.(png|jpe?g|gif|webp)$/i.test(f.name)),
        );
      if (imageFiles.length === 0) return;
      e.preventDefault();

      const saved: Array<{
        path: string;
        name: string;
        size: number;
        dataUrl: string;
        previewUrl: string;
      }> = [];
      for (const file of imageFiles) {
        try {
          const buffer = await file.arrayBuffer();
          // file.type 为空时按文件名推一次，否则主进程会把 PNG 存成 .jpg
          const ext = /\.(png|jpe?g|gif|webp)$/i.exec(file.name)?.[1]?.toLowerCase();
          const mime =
            file.type ||
            (ext === "png" ? "image/png"
              : ext === "gif" ? "image/gif"
              : ext === "webp" ? "image/webp"
              : "image/jpeg");
          saved.push(await window.udash.saveClipboardImage(new Uint8Array(buffer), mime));
        } catch {
          /* 单张失败不影响其它图 */
        }
      }
      await addImageFiles(saved);
    },
    [addImageFiles],
  );

  /** 移除附件；已上传但还没发送的顺手删掉远端文件，避免留下孤儿 */
  const handleRemoveAttachment = useCallback((id: string) => {
    const target = attachmentsRef.current.find((a) => a.id === id);
    setAttachments((prev) => prev.filter((a) => a.id !== id));
    if (target?.fileId) {
      agent.request("files/delete", { fileId: target.fileId }).catch(() => {});
    }
  }, []);

  // 监听队列和活跃状态
  useEffect(() => {
    const u1 = agent.onQueueChange(setQueuedItems);
    const u2 = agent.onActiveChange(setIsActive);
    return () => { u1(); u2(); };
  }, []);

  // 监听索引进度
  useEffect(() => {
    const u3 = agent.onIndexingChange((phase) => {
      setIndexingPhase(phase);
      if (phase === "done") {
        // done 后延迟 1 秒清除，避免闪烁
        setTimeout(() => setIndexingPhase(""), 1000);
      }
    });
    return u3;
  }, []);

  // 监听 Plan 生成、步骤更新、Todo 更新（只注册一次，通过 messagesRef 访问最新 messages）
  useEffect(() => {
    const u4 = agent.onPlanGenerated((event: any) => {
      if (event.plan) {
        const msgs = messagesRef.current;
        planMsgIndexRef.current = msgs.length - 2;
        todoAnchorIdx.current = msgs.length - 2;
        setPlanData({ title: event.plan.title, status: event.plan.status });
        const steps = event.plan.steps;
        // 从 Plan 步骤自动初始化 todos
        if (steps && steps.length > 0) {
          setTodos(steps.map((s: any, i: number) => ({
            id: `step-${i + 1}`,
            content: s.description ?? s.content ?? `Step ${i + 1}`,
            status: s.status === "done" ? "completed" as const : "pending" as const,
            dependencies: s.deps ?? s.dependencies,
          })));
        }
      }
    });
    const u5 = agent.onPlanUpdate((event: any) => {
      // 非 Plan / Chain 模式且非执行中 → 忽略旧 plan 更新
      if (agentModeRef.current !== "plan" && agentModeRef.current !== "chain" && !executingPlanRef.current) return;
      if (event.plan) {
        setPlanData({ title: event.plan.title, status: event.plan.status });
        const steps = event.plan.steps;
        if (steps && steps.length > 0) {
          setTodos((prevTodos) => {
            const prevMap = new Map(prevTodos.map((t) => [t.id, t]));
            return steps.map((s: any, i: number) => {
              const id = `step-${i + 1}`;
              const prev = prevMap.get(id);
              const newStatus = s.status === "done" ? "completed" as const : "pending" as const;
              // 保留更细粒度的 in_progress 状态，不让 plan_step 的 pending 覆盖
              const actualStatus = prev?.status === "in_progress" && newStatus === "pending"
                ? "in_progress" as const
                : newStatus;
              return {
                id,
                content: s.description ?? s.content ?? `Step ${i + 1}`,
                status: actualStatus,
                dependencies: s.deps ?? s.dependencies,
              };
            });
          });
        }
      }
    });
    const u6 = agent.onTodoUpdate((updatedTodos: TodoItem[]) => {
      // 非 Plan / Chain 模式且非执行中 → 忽略 todo 更新
      if (agentModeRef.current !== "plan" && agentModeRef.current !== "chain" && !executingPlanRef.current) return;
      setTodos(updatedTodos);
      // 记录 todos 应锚定到当前最后一个 user 消息位置
      if (updatedTodos.length > 0 && todoAnchorIdx.current < 0) {
        const msgs = messagesRef.current;
        for (let i = msgs.length - 1; i >= 0; i--) {
          if (msgs[i].role === "user") {
            todoAnchorIdx.current = i;
            break;
          }
        }
      }
    });
    const u7 = agent.onContextUsage((usage) => {
      setCtxUsage(usage);
    });
    const u8 = agent.onChainNext((evt) => {
      setChainState((prev) => {
        if (!prev) return prev;
        const updated = {
          ...prev,
          tasks: prev.tasks.map((t) =>
            t.id === evt.task.id
              ? { ...t, status: "in_progress" as const, name: evt.task.name, description: evt.task.description }
              : t,
          ),
          currentIndex: evt.index,
        };
        return updated;
      });
    });
    const u9 = agent.onChainDone(() => {
      setExecutingChain(false);
      setChainState((prev) => {
        if (!prev) return prev;
        return {
          ...prev,
          tasks: prev.tasks.map((t) =>
            t.status === "in_progress" ? { ...t, status: "completed" as const } : t,
          ),
        };
      });
    });
    const u10 = agent.onChainContinue(() => {
      // 链队列还有更多任务，保持 executingChain 为 true
    });
    return () => { u4(); u5(); u6(); u7(); u8(); u9(); u10(); };
  }, []);

 useEffect(() => {
   // 切换前：保存当前 session 的消息到内存缓存
   const prevId = prevSessionIdRef.current;
   if (prevId && messagesRef.current.length > 0) {
     // 存入前裁剪，避免缓存撑爆内存
     sessionMessagesCache.current.set(prevId, {
       messages: trimMessages(messagesRef.current, maxMessagesMemoryRef.current),
       stream: streamRef.current,
       sending: sendingRef.current,
       ctxUsage,
     });
     // 缓存上限驱逐：超过上限删除最旧的 session
     if (sessionMessagesCache.current.size > MAX_CACHED_SESSIONS) {
       const firstKey = sessionMessagesCache.current.keys().next().value;
       if (firstKey) sessionMessagesCache.current.delete(firstKey);
     }
   }
   prevSessionIdRef.current = currentSessionId;

   // 检查新 session 是否有缓存消息（说明该 session 正在运行中）
   const cached = currentSessionId ? sessionMessagesCache.current.get(currentSessionId) : undefined;
   if (cached && cached.messages.length > 0) {
     // 从缓存恢复，不从磁盘加载（磁盘尚未持久化运行中的 turn）
     setMessages(cached.messages);
     if (cached.stream) setCurrentStream(cached.stream);
     setSending(cached.sending);
     setCtxUsage(cached.ctxUsage ?? null);
   } else {
     setMessages([]);
     setCurrentStream(null);
     setSending(false);
     setCtxUsage(null);
     // 从磁盘加载会话历史
     if (currentSessionId) {
       loadHistory(currentSessionId);
     }
   }

   setStopping(false);
   setApproving(false);
   setTodos([]);
   setPlanData(null);
   setExpandedUserMsgs(new Set());
   setPushedUserMsgs(new Set());
   setStickyClipBottoms(new Map());
   console.log("[CHAT] currentSessionId changed to:", currentSessionId, "cached:", !!cached?.messages.length);
   // 重新读取 render window size（可能被 Settings 更新了），同步到 loadedCount
   let windowSize = 8;
    try {
      const raw = localStorage.getItem("udash_settings");
      windowSize = raw ? (JSON.parse(raw).chatRenderWindowSize ?? 8) : 8;
      setChatRenderWindowSize(windowSize);
      setMaxMessagesMemory(raw ? (JSON.parse(raw).maxMessagesMemory ?? 200) : 200);
    } catch {}
    setCurrentPage(0);
    todoAnchorIdx.current = -1;
    todoAnchorIdx.current = -1;
    planMsgIndexRef.current = -1;
    // 重置概览相关状态，避免旧会话的滚动状态污染新会话
    autoScrollPausedRef.current = false;
    overviewScrollTops.current = [];
    setCurrentOverviewIdx(null);

    // 恢复该会话的未发送草稿
    if (currentSessionId) {
      try {
        const draft = localStorage.getItem(`udash_draft_${currentSessionId}`);
        if (draft) setInput(draft);
        else setInput("");
      } catch { setInput(""); }
    } else {
      setInput("");
    }
  }, [currentSessionId]);

  // 输入内容变更时持久化草稿
  useEffect(() => {
    if (!currentSessionId) return;
    try {
      if (input.trim()) {
        localStorage.setItem(`udash_draft_${currentSessionId}`, input);
      } else {
        localStorage.removeItem(`udash_draft_${currentSessionId}`);
      }
    } catch { /* ignore */ }
  }, [input, currentSessionId]);

  // 监听 Settings 变更，重新读取纯前端配置（如 chatRenderWindowSize、maxMessagesMemory）
  useEffect(() => {
    const handler = () => {
      try {
        const raw = localStorage.getItem("udash_settings");
        const size = raw ? (JSON.parse(raw).chatRenderWindowSize ?? 8) : 8;
        const memLimit = raw ? (JSON.parse(raw).maxMessagesMemory ?? 200) : 200;
        setChatRenderWindowSize(size);
        setMaxMessagesMemory(memLimit);
        setCurrentPage(0); // 窗口大小变了，回到最新页
      } catch {}
    };
    window.addEventListener("udash-settings-saved", handler);
    return () => window.removeEventListener("udash-settings-saved", handler);
  }, []);

  // 自动翻页：blur 过渡完成后，滚动到页面顶部/底部
  // 优先 pendingAutoPageSwitch（自动翻页），其次 pendingJumpOverviewIdx（overview bar 点击）
  useLayoutEffect(() => {
    if (pageTransitioning) return;
    const container = chatMessagesRef.current;
    if (!container) return;

    // ----- 自动翻页 -----
    const autoDir = pendingAutoPageSwitch.current;
    pendingAutoPageSwitch.current = null;
    if (autoDir) {
      pendingJumpOverviewIdx.current = null; // 清理，避免干扰
      if (autoDir === "newer") {
        container.scrollTo({ top: 0, behavior: "auto" });
      } else {
        container.scrollTo({ top: container.scrollHeight - container.clientHeight, behavior: "auto" });
      }
      return;
    }
  }, [pageTransitioning]);

  // overview bar 跳转：跨页时 currentPage 变化后触发，瞬时定位到目标元素
  useLayoutEffect(() => {
    const targetIdx = pendingJumpOverviewIdx.current;
    if (targetIdx == null) return;
    // 自动翻页进行中则不处理
    if (pendingAutoPageSwitch.current) return;

    pendingJumpOverviewIdx.current = null;
    const container = chatMessagesRef.current;
    if (!container) return;

    const el = container.querySelector<HTMLElement>(`[data-overview-idx="${targetIdx}"]`);
    if (el) {
      // 临时取消 sticky 获取文档流中的真实位置，计算准确的 scrollTop
      const prevPos = el.style.position;
      el.style.position = "static";
      const er = el.getBoundingClientRect();
      el.style.position = prevPos;
      const cr = container.getBoundingClientRect();
      container.scrollTo({ top: container.scrollTop + er.top - cr.top, behavior: "instant" });
    }
  }, [currentPage]);

  // 接收来自编辑器选区的 "Add to Chat" 内容（追加模式）
  useEffect(() => {
    if (pendingInput != null && pendingInput !== "") {
      setInput((prev) => (prev ? prev + "\n" + pendingInput : pendingInput));
      onClearPending?.();
    }
  }, [pendingInput]);

  // 存储完整消息（追加模式，用户看到精简版，发送时替换为完整版）
  const fullMessageRef = useRef<string | null>(null);
  useEffect(() => {
    if (pendingFullMessage != null && pendingFullMessage !== "") {
      fullMessageRef.current = fullMessageRef.current
        ? fullMessageRef.current + "\n\n" + pendingFullMessage
        : pendingFullMessage;
      onClearFullMessage?.();
    }
  }, [pendingFullMessage]);

  // 用户手动清空输入框时，同步清空完整消息
  useEffect(() => {
    if (input === "" && fullMessageRef.current) {
      fullMessageRef.current = null;
    }
  }, [input]);

  async function loadHistory(sessionId: string) {
    try {
      const result = await agent.getSessionHistory(sessionId);
      const history = result.history;
      const persistedTokens = result.ctxTokens;
      if (!history || history.length === 0) return;
      const msgs: ChatMessage[] = [];
      for (const item of history) {
        if (item.role === "user") {
          // 历史里的用户消息可能是多模态数组；这里还原文字 + 图片数量。
          // Files API 不提供原图下载，所以历史里拿不回缩略图，只能显示占位芯片。
          const raw = item.content as unknown as string | Array<{ type: string; text?: string }>;
          const text =
            typeof raw === "string"
              ? raw
              : raw.filter((p) => p.type === "text").map((p) => p.text ?? "").join("\n");
          const imageCount = Array.isArray(raw)
            ? raw.filter((p) => p.type === "file" || p.type === "image_url").length
            : 0;
          msgs.push({
            role: "user",
            blocks: [{ type: "text", content: text }],
            ...(imageCount > 0
              ? {
                  images: Array.from({ length: imageCount }, (_, i) => ({ name: `图片 ${i + 1}` })),
                }
              : {}),
          });
        } else if (item.role === "assistant") {
          const blocks: StreamBlock[] = [];
          if (item.content) {
            blocks.push({ type: "text", content: item.content });
          }
          if (item.tool_calls) {
            for (const tc of item.tool_calls) {
              blocks.push({
                type: "tool",
                call: {
                  id: tc.id,
                  name: tc.function?.name ?? "",
                  arguments: tc.function?.arguments ?? "",
                  status: "completed",
                },
              });
            }
          }
          // 合并到上一个 assistant 消息（tool loop 产生多个连续 assistant）
          const last = msgs.length > 0 ? msgs[msgs.length - 1] : null;
          if (last && last.role === "assistant") {
            last.blocks.push(...blocks);
          } else {
            msgs.push({ role: "assistant", blocks });
          }
        }
      }
      // 历史是异步到货的：若期间用户已经切走，或当前会话已经有流在跑
      // （例如点推荐问答后立刻发消息），就不能再用磁盘历史整体覆盖 messages，
      // 否则正在流式的回答会落到错误的槽位（答案写进上面的旧回答）。
      if (displayedSessionIdRef.current !== sessionId || streamRef.current) return;
      if (msgs.length > 0) {
        setMessages(trimMessages(msgs, maxMessagesMemoryRef.current));
        if (persistedTokens) {
          // 后端持久化的精确值
          setCtxUsage({ currentTokens: persistedTokens, maxTokens: ctxMaxTokensRef.current });
        } else {
          // 粗略估算
          let tokens = 0;
          for (const m of msgs) {
            for (const b of m.blocks) {
              if (b.type === "text") tokens += Math.ceil(b.content.length / 3.5);
            }
          }
          setCtxUsage({ currentTokens: tokens, maxTokens: ctxMaxTokensRef.current });
        }
      }

      // 从磁盘恢复 todos
      try {
        const todoStatus = await agent.todoStatus(sessionId);
        if (todoStatus?.todos && todoStatus.todos.length > 0) {
          setTodos(todoStatus.todos);
        }
      } catch {
        // todos 恢复失败不影响
      }
    } catch {
      // 历史加载失败不影响
    }
  }

  // 构建概览条数据：从 messages 中提取用户消息文本（跳过 hidden）
  const overviewItems = useMemo(() => {
    const items: Array<{ userText: string }> = [];
    for (let i = 0; i < messages.length; i++) {
      const msg = messages[i];
      if (msg.role === "user" && !msg.hidden) {
        const text = msg.blocks[0]?.type === "text" ? msg.blocks[0].content : "";
        items.push({ userText: text });
      }
    }
    return items;
  }, [messages]);

  // 滚动时找出最靠近容器顶部的消息索引（只高亮一个）
  useEffect(() => {
    const container = chatMessagesRef.current;
    if (!container) return;

    const update = () => {
      const tops = overviewScrollTops.current;
      if (tops.length === 0) return;
      const scrollTop = container.scrollTop;
      let closestIdx: number | null = null;
      let closestDist = Infinity;
      for (let i = 0; i < tops.length; i++) {
        const top = tops[i];
        if (top === undefined) continue; // 跳过稀疏数组的空槽
        const dist = Math.abs(top - scrollTop);
        if (dist < closestDist) {
          closestDist = dist;
          closestIdx = i;
        }
      }
      if (closestIdx != null) {
        setCurrentOverviewIdx((prev) => prev !== closestIdx ? closestIdx : prev);
      }
    };

    container.addEventListener("scroll", update, { passive: true });
    update();

    return () => container.removeEventListener("scroll", update);
  }, []);
  // 计算 overviewScrollTops，并同步更新 currentOverviewIdx
  // 注意：data-overview-idx 挂在 position:sticky 的元素上，粘滞时
  // getBoundingClientRect().top 会偏移。这里临时取消 sticky 读位置再恢复。
  useEffect(() => {
    const container = chatMessagesRef.current;
    if (!container || overviewItems.length === 0) return;

    const raf = requestAnimationFrame(() => {
      const items = container.querySelectorAll<HTMLElement>("[data-overview-idx]");
      // 用 data-overview-idx 作为稀疏数组索引，而非 DOM 顺序 push
      const tops: number[] = [];
      const cr = container.getBoundingClientRect();
      for (let i = 0; i < items.length; i++) {
        const el = items[i];
        const idxAttr = el.getAttribute("data-overview-idx");
        const idx = idxAttr != null ? parseInt(idxAttr, 10) : -1;
        if (idx < 0) continue;
        // 临时去掉 sticky，让 getBoundingClientRect 返回文档流中的真实位置
        const prevPos = el.style.position;
        el.style.position = "static";
        const er = el.getBoundingClientRect();
        el.style.position = prevPos;
        tops[idx] = container.scrollTop + er.top - cr.top;
      }
      overviewScrollTops.current = tops;

      // ★ 同步更新 currentOverviewIdx，确保概览高亮与当前位置一致
      if (items.length > 0) {
        const scrollTop = container.scrollTop;
        let closestIdx: number | null = null;
        let closestDist = Infinity;
        for (let i = 0; i < tops.length; i++) {
          const top = tops[i];
          if (top === undefined) continue; // 跳过稀疏数组的空槽
          const dist = Math.abs(top - scrollTop);
          if (dist < closestDist) {
            closestDist = dist;
            closestIdx = i;
          }
        }
        if (closestIdx != null) {
          setCurrentOverviewIdx((prev) => prev !== closestIdx ? closestIdx : prev);
        }
      }
    });
    return () => cancelAnimationFrame(raf);
  }, [overviewItems, messages.length, currentPage, expandedUserMsgs]);

  // 根据滚动位置判定哪些展开消息被顶走，同时计算裁剪边界
  // 裁剪边界由下一条消息(C)的实际屏幕 bottom 决定——B 不能跨过 C 的底部
  useEffect(() => {
    const container = chatMessagesRef.current;
    if (!container) return;

    const check = () => {
      if (expandedUserMsgs.size === 0) {
        if (pushedUserMsgs.size > 0) setPushedUserMsgs(new Set());
        if (stickyClipBottoms.size > 0) setStickyClipBottoms(new Map());
        return;
      }
      const tops = overviewScrollTops.current;
      const st = container.scrollTop;
      const cr = container.getBoundingClientRect();
      const newPushed = new Set<number>();
      const newBottoms = new Map<number, number>();

      const sections = container.querySelectorAll<HTMLElement>("[data-user-idx]");
      for (let i = 0; i < sections.length; i++) {
        const el = sections[i];
        const userIdx = el.getAttribute("data-user-idx");
        if (userIdx == null) continue;
        const uid = parseInt(userIdx, 10);
        if (!expandedUserMsgs.has(uid)) continue;
        const ovAttr = el.getAttribute("data-overview-idx");
        const ovIdx = ovAttr != null ? parseInt(ovAttr, 10) : -1;
        if (ovIdx < 0) continue;

        // 找下一条消息的 sticky-section
        const nextEl = container.querySelector<HTMLElement>(`[data-overview-idx="${ovIdx + 1}"]`);
        if (nextEl) {
          const nr = nextEl.getBoundingClientRect();
          // C 的 bottom 相对于容器顶部
          const cBottom = nr.bottom - cr.top;
          // C 进入 sticky 阈值区域（top ≤ 12，对应 sticky top:-12 实际显示从 0 开始）
          if (nr.top <= cr.top + 12 && cBottom > 0) {
            newBottoms.set(uid, Math.max(60, cBottom));
          }
        }

        // 下一条消息到达 sticky 阈值时，标记为被顶走
        const nextPos = tops[ovIdx + 1];
        if (nextPos != null && st >= nextPos - 20) {
          newPushed.add(uid);
        }
      }

      setPushedUserMsgs((prev) => {
        if (prev.size === newPushed.size && [...prev].every((x) => newPushed.has(x))) return prev;
        return newPushed;
      });
      setStickyClipBottoms((prev) => {
        if (prev.size === newBottoms.size) {
          let same = true;
          for (const [k, v] of newBottoms) {
            if (prev.get(k) !== v) { same = false; break; }
          }
          if (same) return prev;
        }
        return newBottoms;
      });
    };

    check();
    container.addEventListener("scroll", check, { passive: true });
    return () => container.removeEventListener("scroll", check);
  }, [expandedUserMsgs]);

  // 监听用户手动滚动：离开底部时暂停自动跟随，滚回底部时恢复
  // 同时检测滚动边界，自动翻页
  useEffect(() => {
    const container = chatMessagesRef.current;
    if (!container) return;
    let wasAtBottom = true;

    const onScroll = () => {
      const { scrollTop, scrollHeight, clientHeight } = container;
      const atBottom = scrollHeight - scrollTop - clientHeight < 30;

      if (atBottom && !wasAtBottom) {
        autoScrollPausedRef.current = false;
      } else if (!atBottom && wasAtBottom) {
        autoScrollPausedRef.current = true;
      }
      wasAtBottom = atBottom;

      // ★ 自动翻页：滚动超出当前页边界时切换到相邻页
      if (pageTransitioningRef.current) return;
      const now = Date.now();
      if (now - lastAutoSwitchTimeRef.current < 600) return;

      const ri = renderItemsRef.current;
      const pSize = chatRenderWindowSize;
      const totalPages = Math.max(1, Math.ceil(ri.length / pSize));
      const curPage = currentPageRef.current;

      // 顶部→更旧页（page+1），底部→更新页（page-1）
      let targetPage: number | null = null;
      let autoDir: "newer" | "older" | null = null;

      if (scrollTop <= 5 && curPage < totalPages - 1) {
        targetPage = curPage + 1;
        autoDir = "older";
      } else if (scrollHeight - scrollTop - clientHeight <= 5 && curPage > 0) {
        targetPage = curPage - 1;
        autoDir = "newer";
      }

      if (targetPage == null || autoDir == null) return;

      lastAutoSwitchTimeRef.current = now;
      pageTransitioningRef.current = true;
      pendingAutoPageSwitch.current = autoDir;
      autoScrollPausedRef.current = true;
      setPageTransitioning(true);
      setTimeout(() => {
        setCurrentPage(targetPage);
        requestAnimationFrame(() => {
          requestAnimationFrame(() => {
            setPageTransitioning(false);
            pageTransitioningRef.current = false;
          });
        });
      }, 200);
    };

    container.addEventListener("scroll", onScroll, { passive: true });
    return () => container.removeEventListener("scroll", onScroll);
  }, []);

  /**
   * 展开/收折用户消息。
   *
   * sticky 标题栏始终只展示首行截断，展开时额外在文档流中插入完整内容。
   * 只需按 delta 补偿滚动即可。
   */
  const handleToggleExpand = useCallback((userIdx: number, _e: React.MouseEvent) => {
    // 如果用户正在框选文字，不触发展开/收折
    const selection = window.getSelection();
    if (selection && selection.toString().trim().length > 0) return;

    const oldScrollHeight = chatMessagesRef.current?.scrollHeight ?? 0;

    flushSync(() => {
      setExpandedUserMsgs((prev) => {
        const next = new Set(prev);
        if (next.has(userIdx)) next.delete(userIdx);
        else next.add(userIdx);
        return next;
      });
    });

    const container = chatMessagesRef.current;
    if (!container) return;
    const newScrollHeight = container.scrollHeight;
    const delta = newScrollHeight - oldScrollHeight;
    if (Math.abs(delta) <= 0.5) return;

    if (!autoScrollPausedRef.current) {
      container.scrollBy({ top: delta, behavior: "instant" as ScrollBehavior });
    }
    // 浏览历史时不补偿：展开内容在 sticky 下方，未影响上方已浏览区域
  }, []);

  // 跳转到指定消息 — overview bar 点击
  // 跨页：直接切换页面，由 useLayoutEffect([currentPage]) 负责瞬时定位 + flash 动画
  // 同页：瞬时滚动 + flash 动画
  const handleJumpToOverview = useCallback((overviewIdx: number) => {
    pendingAutoPageSwitch.current = null; // 用户点击优先，清除自动翻页
    const container = chatMessagesRef.current;
    if (!container) return;

    const mapping = overviewToRenderIdxRef.current;
    const targetRenderIdx = mapping[overviewIdx];
    if (targetRenderIdx == null || targetRenderIdx < 0) return;

    const ri = renderItemsRef.current;
    const pSize = chatRenderWindowSize;
    const targetPage = Math.floor((ri.length - 1 - targetRenderIdx) / pSize);
    const curPage = currentPageRef.current;

    autoScrollPausedRef.current = true;

    if (targetPage !== curPage) {
      // 跨页：记录目标 overviewIdx，切页后由 useLayoutEffect([currentPage]) 瞬时定位
      pendingJumpOverviewIdx.current = overviewIdx;
      setCurrentPage(targetPage);
    } else {
      // 同页：直接瞬时跳转
      const top = overviewScrollTops.current[overviewIdx];
      if (top != null) {
        container.scrollTo({ top, behavior: "instant" });
      } else {
        // fallback：元素不存在于预存中，用 DOM 定位
        const el = container.querySelector<HTMLElement>(`[data-overview-idx="${overviewIdx}"]`);
        if (el) {
          const prevPos = el.style.position;
          el.style.position = "static";
          const er = el.getBoundingClientRect();
          el.style.position = prevPos;
          const cr = container.getBoundingClientRect();
          container.scrollTo({ top: container.scrollTop + er.top - cr.top, behavior: "instant" });
        }
      }
    }
  }, [chatRenderWindowSize]);

  const handleApprove = useCallback(async () => {
    setApproving(true);
    try {
        await agent.approveTool();
      } catch (e) {
      console.error("approve failed", e);
    } finally {
      setApproving(false);
    }
  }, []);

  const handleReject = useCallback(async () => {
    setApproving(true);
    try {
      await agent.rejectTool();
    } catch (e) {
      console.error("reject failed", e);
    } finally {
      setApproving(false);
    }
  }, []);

  useEffect(() => {
    if (autoScrollPausedRef.current) return;
    // 用 rAF 确保 DOM 布局已更新
    requestAnimationFrame(() => {
      // ★ 二次检查：防止 rAF 回调在 overview 跳转后才执行，产生滚动冲突
      if (autoScrollPausedRef.current) return;
      chatEndRef.current?.scrollIntoView({ behavior: "auto" });
    });
  }, [messages, currentStream]);

  // —— 语音录制 ————————————————————————————————————————

  /** 将 Float32Array 重采样为 16kHz Int16 PCM，返回 base64 */
  function pcmToBase64(samples: Float32Array, srcRate: number): string {
    if (srcRate === 16000) {
      // 无需重采样，直接转 Int16
      const i16 = new Int16Array(samples.length);
      for (let i = 0; i < samples.length; i++) {
        i16[i] = Math.max(-32768, Math.min(32767, Math.round(samples[i] * 32768)));
      }
      return bufferToBase64(i16.buffer);
    }
    // 线性重采样到 16kHz
    const ratio = srcRate / 16000;
    const outLen = Math.floor(samples.length / ratio);
    const i16 = new Int16Array(outLen);
    for (let i = 0; i < outLen; i++) {
      const srcIdx = i * ratio;
      const i0 = Math.floor(srcIdx);
      const i1 = Math.min(i0 + 1, samples.length - 1);
      const frac = srcIdx - i0;
      const val = samples[i0] * (1 - frac) + samples[i1] * frac;
      i16[i] = Math.max(-32768, Math.min(32767, Math.round(val * 32768)));
    }
    return bufferToBase64(i16.buffer);
  }

  function bufferToBase64(buf: ArrayBuffer): string {
    const bytes = new Uint8Array(buf);
    let binary = "";
    for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
    return btoa(binary);
  }

  const startStreamingVoice = useCallback(async () => {
    try {
      // 1) 启动流式 worker
      const started = await window.udash.sttStartStreaming();
      if (!started.success) {
        alert("无法启动语音识别: " + (started.error || "未知错误"));
        return;
      }
      // 2) 订阅结果
      voiceLastPartialRef.current = "";
      sttUnsubRef.current?.();
      sttUnsubRef.current = window.udash.onSttResult((result) => {
        if (result.type === "partial" && result.text) {
          // 替换当前 partial 文本（而非追加）
          const prev = voiceLastPartialRef.current;
          setInput((inp) => inp.slice(0, inp.length - prev.length) + (result.text || ""));
          voiceLastPartialRef.current = result.text || "";
        } else if (result.type === "final" && result.text) {
          setInput((inp) => {
            const prev = voiceLastPartialRef.current;
            voiceLastPartialRef.current = "";
            return inp.slice(0, inp.length - prev.length) + (result.text || "");
          });
        } else if (result.type === "error") {
          console.warn("[Voice] 流式错误:", result.error);
        }
      });
      // 3) 启动麦克风
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      voiceStreamRef.current = stream;
      const ctx = new AudioContext();
      voiceCtxRef.current = ctx;
      voiceRateRef.current = ctx.sampleRate;
      voiceChunksRef.current = [];

      const source = ctx.createMediaStreamSource(stream);
      const processor = ctx.createScriptProcessor(4096, 1, 1);
      processor.onaudioprocess = (e) => {
        voiceChunksRef.current.push(new Float32Array(e.inputBuffer.getChannelData(0)));
      };
      source.connect(processor);
      processor.connect(ctx.destination);

      // 4) 周期性 flush 音频到 worker（每 150ms）
      flushTimerRef.current = setInterval(() => {
        const chunks = voiceChunksRef.current;
        if (chunks.length === 0) return;
        // 拼接并重采样
        let totalLen = 0;
        for (const c of chunks) totalLen += c.length;
        const merged = new Float32Array(totalLen);
        let off = 0;
        for (const c of chunks) { merged.set(c, off); off += c.length; }
        voiceChunksRef.current = []; // 清空已发送
        // 计算音量 RMS 用于闪光
        let sum = 0;
        for (let i = 0; i < merged.length; i++) sum += merged[i] * merged[i];
        const rms = Math.sqrt(sum / merged.length);
        setVoiceFlashing(rms > 0.02);
        // 转 16kHz Int16 base64 发送
        const b64 = pcmToBase64(merged, voiceRateRef.current);
        window.udash.sttSendAudio(b64).catch(() => {});
      }, 150);

      setVoiceRecording(true);
    } catch (e: any) {
      console.error("[Voice] 启动失败:", e.message);
      stopStreamingVoice();
    }
  }, []);

  const stopStreamingVoice = useCallback(() => {
    if (flushTimerRef.current) { clearInterval(flushTimerRef.current); flushTimerRef.current = null; }
    voiceStreamRef.current?.getTracks().forEach((t) => t.stop());
    voiceCtxRef.current?.close();
    voiceStreamRef.current = null;
    voiceCtxRef.current = null;
    voiceChunksRef.current = [];
    setVoiceRecording(false);
    setVoiceFlashing(false);
    sttUnsubRef.current?.();
    sttUnsubRef.current = null;
    window.udash.sttStopStreaming().catch(() => {});
  }, []);

  // 清理浏览器导航跟踪（新会话时重置）
  useEffect(() => { browserNavRef.current.clear(); }, [currentSessionId]);

  // 包装流回调，注入浏览器导航跟随检测
  const withBrowserDetect = useCallback(
    (cb: (state: StreamState) => void): ((state: StreamState) => void) => {
      return (state) => {
        cb(state);
        if (browserFollow && onBrowserNavigate) {
          for (const b of state.blocks) {
            if (
              b.type === "tool" &&
              b.call.name === "BrowserNavigate" &&
              !browserNavRef.current.has(b.call.id)
            ) {
              browserNavRef.current.add(b.call.id);
              try {
                const args = JSON.parse(b.call.arguments);
                if (args.url) onBrowserNavigate(args.url);
              } catch {/* ignore parse errors */}
            }
          }
        }
      };
    },
    [browserFollow, onBrowserNavigate],
  );

 const handleSend = useCallback(async (forcedMsg?: string, apiMessage?: string, modeOverride?: AgentMode) => {
   console.log("[CHAT] handleSend called", { forcedMsg, input: input?.trim(), stopping, currentSessionId, sending });
   // 用户发送新消息，恢复自动滚底
   autoScrollPausedRef.current = false;
   let actualMsg = forcedMsg ?? input;
    const fullOverride = fullMessageRef.current;
    if (!forcedMsg && fullOverride) {
      actualMsg = fullOverride;
      fullMessageRef.current = null;
      onClearFullMessage?.();
    }
    // 只取"已上传成功"的附件；上传中/失败的项不参与发送（发送按钮也已拦住）
    const readyAttachments = attachmentsRef.current.filter((a) => a.fileId && !a.error);
    const userMsg = actualMsg.trim();
    // 允许只发图片不写字：图片本身就是这一轮的全部输入
    if (!userMsg && readyAttachments.length === 0) return;
    if (stopping) return;

    // 显示内容与实际发送内容分离（learn「问AI」：会话里显示题目摘要，实际发送结构化 payload）
    const sendMsg = (apiMessage ?? userMsg).trim();
    // 本次发送使用的模式：显式覆盖优先（问AI 投递必须走 study，
    // 否则 setAgentMode 还没生效，这一轮会退化成 agent 模式）
    const sendMode = modeOverride ?? agentMode;

    setInput("");
    // 发送后清除草稿
    if (currentSessionId) {
      localStorage.removeItem(`udash_draft_${currentSessionId}`);
    }
    setSending(true);

    // 立即显示 Thinking... 指示器，不等首事件到达
    setCurrentStream({ status: "thinking", blocks: [], done: false, error: null });

    // 捕获本轮对话的唯一 id（user 与 assistant 占位共用）。
    // 用 messagesRef 而不是闭包里的 messages，避免连续发送（推荐问答连点）时长度读到旧值。
    const turnId = newTurnId();
    const baseLen = messagesRef.current.length;
    const asstIdx = baseLen + 1;

    // 首次提问标记（在添加消息前记录）
    const wasFirstMsg = baseLen === 0;

    const userMessage: ChatMessage = {
      role: "user",
      turnId,
      blocks: [{ type: "text", content: userMsg }],
      // 缩略图只用于展示；真正传给模型的是 file_id
      ...(readyAttachments.length > 0
        ? {
            images: readyAttachments.map((a) => ({
              name: a.name,
              dataUrl: a.dataUrl,
              previewUrl: a.previewUrl,
            })),
          }
        : {}),
    };
    const assistantPlaceholder: ChatMessage = { role: "assistant", turnId, blocks: [] };
    setMessages((prev) => [...prev, userMessage]);
    setMessages((prev) => [...prev, assistantPlaceholder]);
    // 同步快照，让同一帧内的下一次发送看到正确的条数
    messagesRef.current = [...messagesRef.current, userMessage, assistantPlaceholder];
    // 已提交发送：清空输入区的附件（失败重试时用户需要重新选择，换取"不会静默丢图"）
    if (readyAttachments.length > 0) setAttachments([]);

    try {
      await agent.chat(
        sendMsg,
        withBrowserDetect((state) => {
          // 如果用户已切换到其他 session，只更新缓存，不更新 UI
          if (displayedSessionIdRef.current !== currentSessionId) {
            if (state.done && currentSessionId) {
              const cached = sessionMessagesCache.current.get(currentSessionId);
              if (cached) {
                sessionMessagesCache.current.set(currentSessionId, {
                  ...cached,
                  stream: null,
                  sending: false,
                });
              }
            }
            return;
          }
          setCurrentStream(state);
          setMessages((prev) => {
            const updated = [...prev];
            // 优先按 turnId 定位本轮 assistant 占位；下标只作为兜底
            // （消息被裁剪/历史写回后下标会漂移，答案就会写进上一条回答）
            const byId = updated.findIndex((m) => m.turnId === turnId && m.role !== "user");
            const targetIdx = byId >= 0 ? byId : asstIdx;
            if (targetIdx >= 0 && targetIdx < updated.length) {
              const target = updated[targetIdx];
              if (state.error) {
                target.role = "error";
                target.blocks = [{ type: "text", content: state.error }];
              } else {
                const raw = state.blocks.map((b) => {
                  if (b.type === "tool") {
                    return { ...b, call: { ...b.call } };
                  }
                  return { ...b };
                });
                target.blocks = raw;
              }
            }
            return updated;
          });
          if (state.done) {
            notifyTaskComplete();
            setCurrentStream(null);
            setSending(false);
            setMessages((prev) => trimMessages(prev, maxMessagesMemoryRef.current));
            onRefreshTreeRef.current?.();
          }
        }),
        currentSessionId,
        sendMode,
        sendMode === "agent"
          ? rbacStore.getRole(currentRoleRef.current)?.toolNames
          : undefined,
        // 图片引用（Files API file_id）：只有上传成功的才会进到这里
        readyAttachments.map((a) => ({ fileId: a.fileId as string, filename: a.name })),
      );

      // 首次提问后直接用提问内容作为会话标题（截断）
      if (wasFirstMsg && currentSessionId) {
        const truncated = userMsg.length > 50 ? userMsg.slice(0, 50) + "..." : userMsg;
        agent.request("session/title", { sessionId: currentSessionId, title: truncated }).catch(() => {});
      }
    } catch (e) {
      const errorMsg = e instanceof Error ? e.message : String(e);
      setMessages((prev) => [
        ...prev,
        { role: "error", blocks: [{ type: "text", content: errorMsg }] },
      ]);
      setCurrentStream(null);
      setSending(false);
    }
  }, [input, stopping, currentSessionId, agentMode]);

  // 自动发送消息（Editor 的 "Edit" → Agent）
  const handleSendRef = useRef(handleSend);
  handleSendRef.current = handleSend;
  useEffect(() => {
    if (pendingAutoSend != null && pendingAutoSend !== "") {
      handleSendRef.current(pendingAutoSend);
      onClearAutoSend?.();
    }
  }, [pendingAutoSend]);

  // —— Learn「问AI」投递：中间区域题目窗口 → 本会话（study 模式） ——
  // 上下文放进 ref，这样只订阅一次。subscribeAsk 会在订阅时补发未消费的投递，
  // 若跟着 session 变化反复重订阅，暂存的投递可能被重复消费。
  const learnAskCtxRef = useRef({ currentSessionId, onSelectSession, workspaceRoot });
  learnAskCtxRef.current = { currentSessionId, onSelectSession, workspaceRoot };
  useEffect(() => {
    /** 真正投递：显示题目摘要，发送结构化 payload，并强制这一轮走 study */
    const deliver = (req: { displayText: string; payload: string }) => {
      setAgentMode("study");
      handleSendRef.current(req.displayText, req.payload, "study");
    };
    return learnStore.subscribeAsk((req) => {
      const ctx = learnAskCtxRef.current;
      // 已有真实会话（App 打开项目时必然建好一个），直接投递
      if (ctx.currentSessionId && ctx.currentSessionId !== "default") {
        deliver(req);
        return;
      }
      // 极端情况：还没有会话。先建一个并切过去，等 React 提交后再投递，
      // 否则 handleSend 闭包里拿到的还是旧 sessionId。
      agent
        .createSession(ctx.workspaceRoot || undefined)
        .then((created) => {
          if (created?.sessionId) ctx.onSelectSession?.(created.sessionId);
          setTimeout(() => deliver(req), 0);
        })
        .catch(() => deliver(req));
    });
    // 仅在挂载/卸载时订阅一次
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleStop = useCallback(async () => {
    setStopping(true);
    try {
      await agent.stopChat();
    } catch {
      // ignore
    } finally {
      setStopping(false);
      setSending(false);
      setCurrentStream(null);
    }
  }, []);

  const handleCancelQueued = useCallback((id: string) => {
    agent.cancelQueuedMessage(id);
  }, []);

  const handleQueue = useCallback(async () => {
    setChooseMode(false);
    handleSend();
  }, [handleSend]);

  const handleSteer = useCallback(async () => {
    const msg = input.trim();
    if (!msg) return;
    setInput("");
    setChooseMode(false);
    await agent.steer(msg);
  }, [input]);

  // Chain 模式：启动链式执行
  const executeChainTask = useCallback(
    async (
      taskIndex: number,
      tasks: Array<{ name: string; description: string; supplement?: string }>,
    ) => {
      if (!currentSessionId) return;
      const task = tasks[taskIndex];
      const planPath = await (async () => {
        try {
          const status = (await agent.request("plan/status", { sessionId: currentSessionId })) as any;
          return status?.path ?? "";
        } catch {
          return "";
        }
      })();

      const execMsg = planPath
        ? `请按计划文件执行。计划文件路径: \`${planPath}\`\n\n执行规则:\n1. 使用 ReadFile 读取计划文件，了解每个步骤的状态\n2. 逐个步骤执行，每完成一步立即用 EditFile 更新计划文件中对应步骤的状态\n3. 优先执行 deps 已全部满足的步骤\n4. 步骤失败则标记为 - [!] 并继续\n5. 禁止输出进度叙述文字，直接执行即可\n6. 全部完成后输出简短总结`
        : `请执行当前计划中的任务。`;

      setMessages((prev) => [
        ...prev,
        { role: "user" as const, hidden: true, blocks: [{ type: "text" as const, content: execMsg }] },
      ]);
      setMessages((prev) => [...prev, { role: "assistant" as const, blocks: [] }]);
      setSending(true);
      setCurrentStream({ status: "thinking" as const, blocks: [], done: false, error: null });

      try {
        await agent.chat(
          execMsg,
          withBrowserDetect((state) => {
          // 如果用户已切换到其他 session，只更新缓存，不更新 UI
          if (displayedSessionIdRef.current !== currentSessionId) {
            if (state.done && currentSessionId) {
              const cached = sessionMessagesCache.current.get(currentSessionId);
              if (cached) {
                sessionMessagesCache.current.set(currentSessionId, {
                  ...cached,
                  stream: null,
                  sending: false,
                });
              }
            }
            return;
          }
            // 节流：非 done 状态下，30ms 内只更新一次（≈33fps），减少频闪
            const now = Date.now();
            if (!state.done && now - _streamThrottleRef.current < 30) return;
            _streamThrottleRef.current = now;

            setCurrentStream(state);
            setMessages((prev) => {
              const updated = [...prev];
              // 动态索引：始终更新最后一条 assistant 消息（与普通聊天一致）
              const asstIdx = updated.length - 1;
              if (asstIdx >= 0 && updated[asstIdx].role === "assistant") {
                const target = updated[asstIdx];
                if (state.error) {
                  target.role = "error";
                  target.blocks = [{ type: "text", content: state.error }];
                } else {
                  target.blocks = state.blocks;
                }
              }
              return updated;
            });
            if (state.done) {
              notifyTaskComplete();
              setCurrentStream(null);
              setSending(false);
              onRefreshTree?.();
            }
          }),
          currentSessionId,
          "agent" as const,
        );

        // 更新 chain 状态：当前任务完成
        setChainState((prev) => {
          if (!prev) return prev;
          return {
            ...prev,
            tasks: prev.tasks.map((t, i) =>
              i === taskIndex ? { ...t, status: "completed" as const } : t,
            ),
          };
        });
      } catch (e) {
        console.error("chain task execution failed:", e);
        setCurrentStream(null);
        setSending(false);
      }
    },
    [currentSessionId, onRefreshTree],
  );

  const handleStartChain = useCallback(
    async (tasks: Array<{ name: string; description: string; supplement?: string }>) => {
      if (!currentSessionId || tasks.length === 0) return;
      setExecutingChain(true);

      // 清空 chat 消息栈
      setMessages([]);
      setCurrentStream(null);

      // 读取 Yolo 模式
      let isYolo = false;
      try {
        const raw = localStorage.getItem("udash_settings");
        if (raw) {
          const saved = JSON.parse(raw);
          isYolo = saved.permissionMode === "yolo";
        }
      } catch {}

      // 1. 添加任务到后端链队列
      const res = await agent.chainAdd(currentSessionId, tasks);
      if (res?.chain) {
        setChainState(res.chain);
      }

      // 2. 取第一个任务
      const first = tasks[0];
      const supplementPart = first.supplement
        ? `[补充信息]\n${first.supplement}\n\n`
        : "";
      const planMessage =
        supplementPart +
        `请为以下任务制定执行计划:\n\n` +
        `任务名: ${first.name}\n` +
        `${first.description}\n\n` +
        `注意: 这是链式队列中的第 1/${tasks.length} 个任务。完成后等待系统自动推进。`;

      // 3. 显示用户消息
      const userMsg = `[Chain] ${first.name}: ${first.description}`;
      setMessages((prev) => [
        ...prev,
        { role: "user" as const, blocks: [{ type: "text" as const, content: userMsg }] },
      ]);
      setMessages((prev) => [
        ...prev,
        { role: "assistant" as const, blocks: [] },
      ]);
      setSending(true);
      setCurrentStream({ status: "thinking" as const, blocks: [], done: false, error: null });

      // 4. Plan 模式生成计划
      try {
        await agent.chat(
          planMessage,
          withBrowserDetect((state) => {
          // 如果用户已切换到其他 session，只更新缓存，不更新 UI
          if (displayedSessionIdRef.current !== currentSessionId) {
            if (state.done && currentSessionId) {
              const cached = sessionMessagesCache.current.get(currentSessionId);
              if (cached) {
                sessionMessagesCache.current.set(currentSessionId, {
                  ...cached,
                  stream: null,
                  sending: false,
                });
              }
            }
            return;
          }
            setCurrentStream(state);
            setMessages((prev) => {
              const updated = [...prev];
              const asstIdx = updated.length - 1;
              if (asstIdx >= 0) {
                const target = updated[asstIdx];
                if (state.error) {
                  target.role = "error";
                  target.blocks = [{ type: "text", content: state.error }];
                } else {
                  target.blocks = state.blocks;
                }
              }
              return updated;
            });
            if (state.done) {
              notifyTaskComplete();
              setCurrentStream(null);
              onRefreshTree?.();
            }
          }),
          currentSessionId,
          "plan" as const,
        );

        // 5. Yolo 模式下自动执行所有任务；非 Yolo 则等待用户手动点击
        if (isYolo) {
          // 执行第一个任务
          await executeChainTask(0, tasks);
          // 同步后端链队列：标记第一个任务完成，推进到下一个
          try { await agent.chainAdvance(currentSessionId); } catch {}

          // 依次为剩余任务生成计划并执行
          for (let i = 1; i < tasks.length; i++) {
            const task = tasks[i];
            const supp = task.supplement
              ? `[补充信息]\n${task.supplement}\n\n`
              : "";
            const planMsg =
              supp +
              `上一个任务已完成，chain 队列自动推进。\n\n` +
              `请为以下任务制定执行计划:\n\n` +
              `任务名: ${task.name}\n` +
              `${task.description}\n\n` +
              `注意: 这是链式队列中的第 ${i + 1}/${tasks.length} 个任务。`;

            const chainUserMsg = `[Chain] ${task.name}: ${task.description}`;
            setMessages((prev) => [
              ...prev,
              { role: "user" as const, blocks: [{ type: "text" as const, content: chainUserMsg }] },
            ]);
            setMessages((prev) => [
              ...prev,
              { role: "assistant" as const, blocks: [] },
            ]);
            setSending(true);
            setCurrentStream({ status: "thinking" as const, blocks: [], done: false, error: null });

            await agent.chat(
              planMsg,
              withBrowserDetect((state) => {
          // 如果用户已切换到其他 session，只更新缓存，不更新 UI
          if (displayedSessionIdRef.current !== currentSessionId) {
            if (state.done && currentSessionId) {
              const cached = sessionMessagesCache.current.get(currentSessionId);
              if (cached) {
                sessionMessagesCache.current.set(currentSessionId, {
                  ...cached,
                  stream: null,
                  sending: false,
                });
              }
            }
            return;
          }
                setCurrentStream(state);
                setMessages((prev) => {
                  const updated = [...prev];
                  const asstIdx = updated.length - 1;
                  if (asstIdx >= 0) {
                    const target = updated[asstIdx];
                    if (state.error) {
                      target.role = "error";
                      target.blocks = [{ type: "text", content: state.error }];
                    } else {
                      target.blocks = state.blocks;
                    }
                  }
                  return updated;
                });
                if (state.done) {
                  notifyTaskComplete();
                  setCurrentStream(null);
                  onRefreshTree?.();
                }
              }),
              currentSessionId,
              "plan" as const,
            );

            // 更新 chain 状态：当前任务进行中
            setChainState((prev) => {
              if (!prev) return prev;
              return {
                ...prev,
                currentIndex: i,
                tasks: prev.tasks.map((t, idx) =>
                  idx === i ? { ...t, status: "in_progress" as const } : t,
                ),
              };
            });

            await executeChainTask(i, tasks);
            // 同步后端链队列：标记当前任务完成，推进到下一个
            try { await agent.chainAdvance(currentSessionId); } catch {}
          }

          // 全部完成
          setChainState((prev) => {
            if (!prev) return prev;
            return {
              ...prev,
              tasks: prev.tasks.map((t) =>
                t.status === "in_progress" ? { ...t, status: "completed" as const } : t,
              ),
            };
          });
        }
        // Yolo 模式：全部完成后清理后端链队列
        if (isYolo) {
          try { await agent.chainClear(currentSessionId); } catch {}
        }
      } catch (e) {
        const errorMsg = e instanceof Error ? e.message : String(e);
        setMessages((prev) => [
          ...prev,
          { role: "error" as const, blocks: [{ type: "text" as const, content: errorMsg }] },
        ]);
      } finally {
        setSending(false);
        setCurrentStream(null);
        setExecutingChain(false);
      }
    },
    [currentSessionId, onRefreshTree, executeChainTask],
  );

  // 切换 Agent 模式时清除旧的 Plan 状态
  const handleModeChange = useCallback((mode: AgentMode) => {
    setAgentMode(mode);
    setModeMenuOpen(false);
    // 用户手动切换模式时，清理上次的 Plan 状态
    setPlanData(null);
    setTodos([]);
    todoAnchorIdx.current = -1;
    planMsgIndexRef.current = -1;
    executingPlanRef.current = false;
    // 切换到 chain 时，从磁盘加载 chain 状态
    if (mode === "chain" && currentSessionId) {
      agent.chainStatus(currentSessionId).then((res) => {
        if (res?.chain) setChainState(res.chain);
      }).catch(() => {});
    }
  }, [currentSessionId]);
  useEffect(() => {
    if (!modeMenuOpen) return;
    const handler = (e: MouseEvent) => {
      if (bottomModeRef.current && !bottomModeRef.current.contains(e.target as Node)) {
        setModeMenuOpen(false);
      }
    };
    // 用 mousedown 而非 click，避免与 React 事件竞态
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, [modeMenuOpen]);

  // 点击外部关闭 model 下拉
  useEffect(() => {
    if (!modelMenuOpen) return;
    const handler = (e: MouseEvent) => {
      if (modelDropdownRef.current && !modelDropdownRef.current.contains(e.target as Node)) {
        setModelMenuOpen(false);
      }
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, [modelMenuOpen]);

  // 点击外部关闭思考强度下拉
  useEffect(() => {
    if (!thinkingMenuOpen) return;
    const handler = (e: MouseEvent) => {
      if (thinkingDropdownRef.current && !thinkingDropdownRef.current.contains(e.target as Node)) {
        setThinkingMenuOpen(false);
      }
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, [thinkingMenuOpen]);

  // 点击外部关闭 copy popup
  useEffect(() => {
    if (copyMenuAsstIdx == null) return;
    const handler = (e: MouseEvent) => {
      const target = e.target as HTMLElement;
      if (!target.closest(".asst-actions-popup") && !target.closest(".asst-actions-dot")) {
        setCopyMenuAsstIdx(null);
      }
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, [copyMenuAsstIdx]);

 const handleKeyDown = (e: React.KeyboardEvent) => {
   console.log("[CHAT] handleKeyDown", { isActive, currentSessionActive, sending, stopping, chooseMode, input: input.trim(), currentSessionId });
   if (e.key === "Enter" && !e.shiftKey) {
     e.preventDefault();
     if (currentSessionActive && input.trim() && !chooseMode) {
       setChooseMode(true);
     } else {
       handleSend();
     }
   }
   if (e.key === "Escape" && chooseMode) {
     setChooseMode(false);
   }
 };

  const handleUndoFile = useCallback((item: FileChangeItem) => {
    setFileChanges((prev) => prev.map((f) => (f.id === item.id ? { ...f, accepted: false } : f)));
  }, []);

  const handleAcceptFile = useCallback((item: FileChangeItem) => {
    setFileChanges((prev) => prev.map((f) => (f.id === item.id ? { ...f, accepted: true } : f)));
  }, []);

  const handleKeepAll = useCallback(() => {
    setFileChanges([]);
  }, []);

  const handleOpenPlanFile = useCallback(async () => {
    if (!currentSessionId) return;
    try {
      const status = await agent.request("plan/status", { sessionId: currentSessionId }) as any;
      const planPath = status?.path;
      if (planPath) {
        const result = await window.udash.fileRead(planPath);
        if (result.content !== undefined) {
          editorStore.openFile(planPath, result.content);
        }
      }
    } catch {
      // 打开失败忽略
    }
  }, [currentSessionId]);

  const handleExecutePlan = useCallback(async () => {
    if (!currentSessionId || executingPlan || sending) return;
    setExecutingPlan(true);
    executingPlanRef.current = true;

    // 获取计划文件路径
    let planPath = "";
    try {
      const status = await agent.request("plan/status", { sessionId: currentSessionId }) as any;
      planPath = status?.path ?? "";
    } catch {
      planPath = "";
    }

    // 将 plan 状态更新为 executing
    if (planData) {
      setPlanData({ ...planData, status: "executing" });
    }

    // 构造执行消息
    const execMsg = planPath
      ? `请按计划文件执行。计划文件路径: \`${planPath}\`\n\n执行规则：\n1. 使用 ReadFile 读取计划文件，了解每个步骤的状态\n2. 逐个步骤执行，每完成一步立即用 EditFile 更新计划文件中对应步骤的状态\n3. 优先执行 deps 已全部满足的步骤\n4. 步骤失败则标记为 - [!] 并继续\n5. 禁止输出进度叙述文字，直接执行即可\n6. 全部完成后输出简短总结`
      : `请执行当前计划中的任务。`;

    const execTurnId = newTurnId();
    const execAsstIdx = messagesRef.current.length + 1;

    const execUserMessage: ChatMessage = { role: "user", hidden: true, turnId: execTurnId, blocks: [{ type: "text", content: execMsg }] };
    const execAssistantPlaceholder: ChatMessage = { role: "assistant", turnId: execTurnId, blocks: [] };
    setMessages((prev) => [...prev, execUserMessage]);
    setMessages((prev) => [...prev, execAssistantPlaceholder]);
    messagesRef.current = [...messagesRef.current, execUserMessage, execAssistantPlaceholder];
    setSending(true);
    setCurrentStream({ status: "thinking", blocks: [], done: false, error: null });

    try {
      await agent.chat(
        execMsg,
        withBrowserDetect((state) => {
          // 如果用户已切换到其他 session，只更新缓存，不更新 UI
          if (displayedSessionIdRef.current !== currentSessionId) {
            if (state.done && currentSessionId) {
              const cached = sessionMessagesCache.current.get(currentSessionId);
              if (cached) {
                sessionMessagesCache.current.set(currentSessionId, {
                  ...cached,
                  stream: null,
                  sending: false,
                });
              }
            }
            return;
          }
          setCurrentStream(state);
          setMessages((prev) => {
            const updated = [...prev];
            const byId = updated.findIndex((m) => m.turnId === execTurnId && m.role !== "user");
            const targetIdx = byId >= 0 ? byId : execAsstIdx;
            if (targetIdx >= 0 && targetIdx < updated.length) {
              const target = updated[targetIdx];
              if (state.error) {
                target.role = "error";
                target.blocks = [{ type: "text", content: state.error }];
              } else {
                const raw = state.blocks.map((b) => {
                  if (b.type === "tool") return { ...b, call: { ...b.call } };
                  return { ...b };
                });
                target.blocks = raw;
              }
            }
            return updated;
          });
          if (state.done) {
            notifyTaskComplete();
            setCurrentStream(null);
            setSending(false);
            setExecutingPlan(false);
            executingPlanRef.current = false;
            onRefreshTreeRef.current?.();
            // 从后端刷新 plan 状态（防止 plan_step_update 未送达时 planData 一直 stuck 在 executing）
            if (currentSessionId) {
              agent.planStatus(currentSessionId).then((res: any) => {
                if (res?.plan && res.exists) {
                setPlanData({ title: res.plan.title, status: res.plan.status });
                } else {
                  // 计划文件不再存在，清除 plan 状态
                  setPlanData(null);
                }
              }).catch(() => {});
            }
            // 推进后端链队列
            (async () => {
              try {
                const adv = await agent.chainAdvance(currentSessionId);
                if (adv?.task) {
                  setChainState(adv.chain);
                  // 还有更多链任务，通知前端
                  if (adv.chain.tasks.some(t => t.status === "in_progress" || t.status === "pending")) {
                    setExecutingChain(true);
                  }
                } else if (adv?.chain) {
                  setChainState(adv.chain);
                  // 链任务全部完成
                  setExecutingChain(false);
                  try { await agent.chainClear(currentSessionId); } catch {}
                }
              } catch {}
            })();
          }
        }),
        currentSessionId,
        "agent",
      );
    } catch (e) {
      console.error("execute plan failed:", e);
      setCurrentStream(null);
      setSending(false);
      setExecutingPlan(false);
      executingPlanRef.current = false;
      // 执行出错时也尝试刷新 plan 状态
      if (currentSessionId) {
        agent.planStatus(currentSessionId).then((res) => {
          if (res?.plan && res.exists) {
            setPlanData({ title: res.plan.title, status: res.plan.status });
          }
        }).catch(() => {});
      }
    }
  }, [currentSessionId, executingPlan, sending, planData, planMsgIndexRef]);

  /**
   * 将 messages[] 预压为 renderItems，以 user+assistant QA pair 为单位。
   * 这使得 sticky 容器可以包含 user 问题 + Plan 卡片。
   */
  const renderItems = useMemo(() => {
    const items: Array<
      | { type: "qa"; userIdx: number; assistantIdx?: number }
      | { type: "error"; idx: number }
    > = [];
    for (let i = 0; i < messages.length; i++) {
      const msg = messages[i];
      if (msg.role === "user") {
        const nextIdx = i + 1;
        const hasAssistant = nextIdx < messages.length && messages[nextIdx].role === "assistant";
        items.push({ type: "qa", userIdx: i, assistantIdx: hasAssistant ? nextIdx : undefined });
        if (hasAssistant) i++; // 跳过已归组的 assistant
      } else if (msg.role === "error") {
        items.push({ type: "error", idx: i });
      }
      // 孤立的 assistant（无前导 user）忽略，不应出现
    }
    return items;
  }, [messages]);
  renderItemsRef.current = renderItems; // 同步快照

  // overviewIdx → renderItems 索引映射，供 handleJumpToOverview 跨页跳转
  const overviewIdxToRenderIdx = useMemo(() => {
    const result: number[] = new Array(overviewItems.length).fill(-1);
    let oi = 0;
    for (let i = 0; i < renderItems.length; i++) {
      const item = renderItems[i];
      if (item.type === "qa" && !messages[item.userIdx].hidden) {
        result[oi] = i;
        oi++;
        if (oi >= overviewItems.length) break;
      }
    }
    return result;
  }, [renderItems, messages, overviewItems]);
  overviewToRenderIdxRef.current = overviewIdxToRenderIdx; // 同步快照

  // 附件还在上传时不允许发送：否则那几张图会被静默丢掉
  const uploadingAttachments = attachments.some((a) => a.uploading);
  const readyAttachmentCount = attachments.filter((a) => a.fileId).length;
  const canSend =
    (input.trim().length > 0 || readyAttachmentCount > 0) && !stopping && !uploadingAttachments;

  return (
    <div
      className="panel"
      style={{ display: "flex", flexDirection: "column", overflow: "clip" }}
    >
      <div className="panel-header panel-header-tabs">
        <button
          className={`panel-tab ${activeTab === "chat" ? "active" : ""}`}
          onClick={() => setActiveTab("chat")}
        >
          Chat
        </button>
        <button
          className={`panel-tab ${activeTab === "preview" ? "active" : ""}`}
          onClick={() => setActiveTab("preview")}
        >
          Preview
        </button>
      </div>

      {/* 调试 Modal：展示 LLM 请求体 */}
      {showDebugModal && debugLLMBody && (
        <div
          style={{ position: "fixed", top: 0, left: 0, right: 0, bottom: 0, background: "rgba(0,0,0,0.7)", zIndex: 9999, display: "flex", alignItems: "center", justifyContent: "center" }}
          onClick={() => setShowDebugModal(false)}
        >
          <div
            style={{ background: "#1e1e2e", color: "#cdd6f4", borderRadius: 12, padding: 24, maxWidth: "90vw", maxHeight: "85vh", overflow: "auto", fontFamily: "monospace", fontSize: 12, whiteSpace: "pre-wrap", wordBreak: "break-all" }}
            onClick={(e) => e.stopPropagation()}
          >
            <div style={{ display: "flex", justifyContent: "space-between", marginBottom: 12 }}>
              <strong>LLM Request Body</strong>
              <button onClick={() => setShowDebugModal(false)} style={{ background: "none", border: "none", color: "#cdd6f4", cursor: "pointer", fontSize: 18 }}>✕</button>
            </div>
            <div>Messages: {debugLLMBody.messages.length} 条 | Tools: {debugLLMBody.tools.length} 个</div>
            <hr style={{ borderColor: "#45475a", margin: "8px 0" }} />
            <pre>{JSON.stringify(debugLLMBody, null, 2)}</pre>
          </div>
        </div>
      )}

      {activeTab === "preview" ? (
      <PreviewPanel />
    ) : (
    <>
      <div className="chat-messages-wrapper">
      <div
        className={`chat-messages${pageTransitioning ? ' page-transitioning' : ''}${bubbleLayout ? ' bubble-layout' : ''}`}
        ref={chatMessagesRef}
      >
        {(() => {
          // 分页：计算当前页的切片区间（page 0 = 最新）
          const totalPages = Math.max(1, Math.ceil(renderItems.length / chatRenderWindowSize));
          const clampedPage = Math.max(0, Math.min(currentPage, totalPages - 1));
          const pageStart = Math.max(0, renderItems.length - (clampedPage + 1) * chatRenderWindowSize);
          const pageEnd = renderItems.length - clampedPage * chatRenderWindowSize;
          const visibleItems = renderItems.slice(pageStart, pageEnd);

          // 预计算 skipped 区间中非隐藏用户消息数，保证 data-overview-idx 偏移正确
          let skippedUserCount = 0;
          for (let i = 0; i < pageStart; i++) {
            const ri = renderItems[i];
            if (ri.type === "qa" && !messages[ri.userIdx].hidden) skippedUserCount++;
          }
          let userMsgCounter = skippedUserCount - 1;

          return (
            <>
              {visibleItems.map((item, renderIdx) => {
          if (item.type === "error") {
            return (
              <Fragment key={`err-${item.idx}`}>
              <div className="chat-msg error">
                <div className="msg-bubble error-bubble">
                  {(() => {
                    const b = messages[item.idx].blocks[0];
                    return b?.type === "text" ? b.content : "Error";
                  })()}
                </div>
              </div>
              </Fragment>
            );
          }
          // type === "qa"
          userMsgCounter++;

          const userMsg = messages[item.userIdx];
          const assistantMsg =
            item.assistantIdx != null ? messages[item.assistantIdx] : null;

          // 统一时间线：不拆分 explored/answer，按原始 blocks 顺序渲染
          // Plan 模式下流式期间隐藏 text block 的 plan 结构内容
          const allText = assistantMsg?.blocks
            .filter((b) => b.type === "text")
            .map((b) => (b.type === "text" ? b.content : ""))
            .join("\n") ?? "";
          const isPlan = hasPlanStructure(allText);
          const streaming =
            item.assistantIdx != null &&
            item.assistantIdx === messages.length - 1 &&
            currentStream != null &&
            !currentStream.done &&
            !currentStream.error;

          // 找到最后一个 thinking block 的索引（用于 isLatest 判定）
          const thinkingIndices: number[] = [];
          assistantMsg?.blocks.forEach((b, j) => {
            if (b.type === "thinking") thinkingIndices.push(j);
          });
          const lastThinkingIdx = thinkingIndices.length > 0 ? thinkingIndices[thinkingIndices.length - 1] : -1;

          return (
            <Fragment key={item.userIdx}>
              {/* sticky 容器：用户消息 + 可选 Plan 卡片 */}
              {!userMsg.hidden && (() => {
                const userText = userMsg.blocks[0]?.type === "text" ? userMsg.blocks[0].content : "";
                const isExpanded = expandedUserMsgs.has(item.userIdx);
                // 被新消息 sticky 顶走时（下一条消息已到达顶部），分离标题栏+正文
                const beingPushed = pushedUserMsgs.has(item.userIdx);
                const clipBottom = stickyClipBottoms.get(item.userIdx);

                return (
                  <>
                    {/* sticky 区域：
                        - 未展开 / 未被顶：展示消息（展开时完整，收折时截断）
                        - 展开被顶：仅展示首行标题，正文分离到下方文档流 */}
                    <div
                      className="sticky-section"
                      data-overview-idx={userMsgCounter}
                      data-user-idx={item.userIdx}
                    >
                      <div className="chat-msg user">
                        <div
                          className={`msg-bubble user-msg-collapsible${isExpanded && !beingPushed && !bubbleLayout ? ' expanded' : ''}`}
                          style={isExpanded && !beingPushed && clipBottom != null && !bubbleLayout ? { maxHeight: clipBottom, overflow: "hidden" } : undefined}
                          // 气泡布局下不做点击展开：文本本身不截断，再折叠只会让人困惑
                          onClick={(e) => { if (!bubbleLayout) handleToggleExpand(item.userIdx, e); }}
                          title={
                            bubbleLayout ? undefined :
                            beingPushed ? "已被新消息顶走" :
                            isExpanded ? "点击收折" : "点击展开"
                          }
                        >
                          {userMsg.images && userMsg.images.length > 0 && (
                            <div className="chat-msg-images">
                              {userMsg.images.map((img, i) =>
                                img.dataUrl ? (
                                  <img
                                    key={i}
                                    src={img.dataUrl}
                                    alt={img.name}
                                    title="点击预览大图"
                                    onClick={() => setPreviewImage(img.previewUrl || img.dataUrl!)}
                                  />
                                ) : (
                                  <span key={i} className="chat-msg-image-chip" title={img.name}>
                                    🖼 {img.name}
                                  </span>
                                ),
                              )}
                            </div>
                          )}
                          <span className="user-msg-text">
                            {userText}
                          </span>
                        </div>
                      </div>
                      {planData && item.userIdx === planMsgIndexRef.current && (
                        <div className="plan-bar plan-bar--minimal">
                          <div className="plan-bar-left" onClick={handleOpenPlanFile} title="点击在编辑器中打开计划文件">
                            <span className={`plan-bar-dot ${planData.status}`} />
                            <span className="plan-bar-title">📋 {planData.title}</span>
                            <span className={`plan-bar-status ${planData.status}`}>
                              {planData.status === "draft" && "Draft"}
                              {planData.status === "executing" && "Executing..."}
                              {planData.status === "completed" && "✓ Done"}
                              {planData.status === "failed" && "✗ Failed"}
                            </span>
                          </div>
                          {planData.status === "draft" && !executingPlan && (
                            <div className="plan-bar-right">
                              <button
                                className="plan-execute-btn"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  handleExecutePlan();
                                }}
                                disabled={executingPlan}
                              >
                                <svg width="10" height="10" viewBox="0 0 24 24" fill="currentColor" style={{marginRight: 4, verticalAlign: 'middle'}}>
                                  <polygon points="5,3 19,12 5,21" />
                                </svg>
                                Start
                              </button>
                            </div>
                          )}
                        </div>
                      )}
                      {item.userIdx === todoAnchorIdx.current && todos.length > 0 && (
                        <PlanTodos todos={todos} />
                      )}
                    </div>

                    {/* 被顶走时：完整内容在正常文档流中 */}
                    {beingPushed && (
                      <div className="chat-msg user expanded-user-content">
                        <div className="msg-bubble">
                          {userText}
                        </div>
                      </div>
                    )}
                  </>
                );
              })()}

              {assistantMsg && (
                <div className="chat-msg assistant">
                  <div className="msg-body">
                    {/* 统一时间线：按 blocks 原始顺序渲染 */}
                    <div className="unified-timeline">
                      {assistantMsg.blocks.map((b, j) => {
                        // Plan 模式下流式期间隐藏 plan 结构文本
                        if (b.type === "text" && streaming && agentMode === "plan" && isPlan) return null;

                        if (b.type === "thinking") {
                          const isLatest = streaming && j === lastThinkingIdx;
                          return <ThoughtBlock key={j} content={b.content} isLatest={isLatest} />;
                        }

                        if (b.type === "tool") {
                          return b.call.name === "subagent_explore"
                            ? <ExploreCard key={j} tc={b.call} />
                            : <ToolCallLine key={j} tc={b.call} />;
                        }

                        if (b.type === "mcp") {
                          return (
                            <div key={j} className="mcp-started-note">
                              <span className="mcp-started-icon">🔌</span>
                              <span>
                                MCP 插件 <strong>{b.plugin}</strong> 已启动
                                {b.tools.length > 0 ? `，${b.tools.length} 个工具可用：${b.tools.join("、")}` : "，未注册任何工具"}
                              </span>
                            </div>
                          );
                        }

                        if (b.type === "text" && b.content) {
                          // 末尾的 ```suggested 推荐问答块不留在正文里，改由下方 chips 呈现
                          // （流式期间同样剥掉）。所有模式都处理：模型常会沿用历史里的
                          // suggested 习惯，若只按 study 判断，围栏就会以纯文本代码块露出来。
                          const display = stripSuggested(b.content);
                          if (!display.trim()) return null;
                          return streaming ? (
                            <pre key={j} className="md-raw">{display}</pre>
                          ) : (
                            <MarkdownView key={j} content={display} />
                          );
                        }

                        return null;
                      })}
                    </div>
                    {/* 推荐问答 chips：点击即把该句作为下一条消息发出（所有模式统一渲染） */}
                    {!streaming &&
                      (() => {
                        const suggestions = parseSuggested(
                          assistantMsg.blocks
                            .filter((b) => b.type === "text")
                            .map((b) => (b.type === "text" ? b.content : ""))
                            .join("\n"),
                        );
                        if (suggestions.length === 0) return null;
                        return (
                          <div className="suggested-chips">
                            {suggestions.map((s, si) => (
                              <button
                                key={si}
                                className="suggested-chip"
                                onClick={() => handleSend(s)}
                              >
                                {s}
                              </button>
                            ))}
                          </div>
                        );
                      })()}
                    {streaming && currentStream && (
                      <StreamIndicator state={currentStream} />
                    )}
                    {streaming &&
                      currentStream?.status === "awaiting_approval" &&
                      currentStream?.pendingApproval && (
                        <ApprovalCard
                          pending={currentStream.pendingApproval}
                          onApprove={handleApprove}
                          onReject={handleReject}
                          approving={approving}
                        />
                      )}
                    {/* 复制按钮：仅已完成的消息，放在消息体内右下角 */}
                    {!streaming && assistantMsg.blocks.some(b => b.type === "text" && b.content) && (
                      <div className="asst-actions">
                        <span
                          className="asst-actions-dot"
                          onClick={(e) => {
                            e.stopPropagation();
                            setCopyMenuAsstIdx(copyMenuAsstIdx === item.assistantIdx ? null : item.assistantIdx!);
                          }}
                          title="更多操作"
                        >
                          ···
                        </span>
                        {copyMenuAsstIdx === item.assistantIdx && (
                          <div className="asst-actions-popup">
                            <button
                              onClick={() => {
                                const text = assistantMsg!.blocks
                                  .filter(b => b.type === "text")
                                  .map(b => b.type === "text" ? b.content : "")
                                  .join("\n");
                                navigator.clipboard
                                  .writeText(stripSuggested(text))
                                  .catch(() => {});
                                setCopyMenuAsstIdx(null);
                              }}
                            >
                              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><rect x="9" y="9" width="13" height="13" rx="2" ry="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>
                              Copy
                            </button>
                            <button
                              onClick={async () => {
                                setCopyMenuAsstIdx(null);
                                if (!currentSessionId) return;
                                const cutoff = Math.floor(item.userIdx / 2);
                                try {
                                  const created = await agent.forkSession(currentSessionId, cutoff);
                                  if (created?.sessionId) {
                                    window.dispatchEvent(new CustomEvent("udash-sessions-changed"));
                                    onSelectSession?.(created.sessionId);
                                  }
                                } catch (err) { console.error("Fork failed:", err); }
                              }}
                            >
                              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M16 3h5v5"/><path d="M21 3L10.5 13.5"/><path d="M8 14H3v-5"/><path d="M3 10l10.5 10.5"/></svg>
                              Fork
                            </button>
                            <button
                                onClick={() => {
                                setCopyMenuAsstIdx(null);
                                const firstBlock = messages[item.userIdx]?.blocks[0];
                                const userText = firstBlock?.type === "text" ? firstBlock.content : "";
                                if (userText) {
                                  setInput("");
                                  // 在下一帧发送，确保 state 已更新
                                  setTimeout(() => handleSend(userText), 0);
                                }
                              }}
                            >
                              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><polyline points="1 4 1 10 7 10"/><polyline points="23 20 23 14 17 14"/><path d="M20.49 9A9 9 0 0 0 5.64 5.64L1 10m22 4l-4.64 4.36A9 9 0 0 1 3.51 15"/></svg>
                              Retry
                            </button>
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                </div>
              )}
            </Fragment>
          );
        })}
            </>
        );
      })()}
        <div ref={chatEndRef} />
      </div>

      <ChatOverviewBar
        items={overviewItems}
        currentIdx={currentOverviewIdx}
        onJumpTo={handleJumpToOverview}
      />

      </div>

      {/* 排队消息提示 */}
      {queuedItems.length > 0 && (
        <div className="queue-area">
          {queuedItems.map((item) => (
            <div key={item.id} className="queue-item">
              <span className="queue-label">{t("chat.queue")}</span>
              <span className="queue-text" title={item.message}>
              </span>
              <button
                className="queue-cancel"
                onClick={() => handleCancelQueued(item.id)}
                title="取消此消息"
              >
                ×
              </button>
            </div>
          ))}
        </div>
      )}

      {/* 索引进度指示 */}
      {indexingPhase && indexingPhase !== "done" && (
        <div className="indexing-hint">
          <span className="dot-pulse" />
          <span className="hint-text">
            {indexingPhase === "boundary_check" && "正在分析任务边界..."}
            {indexingPhase === "llm_detect" && "LLM 正在确认任务边界..."}
            {indexingPhase === "summarizing" && "正在生成任务摘要..."}
            {indexingPhase === "embedding" && "正在生成语义向量..."}
          </span>
        </div>
      )}

      {/* CodeSearch 索引进度指示 — 已移至顶部 */}

      {/* 文件变更确认栏 */}
      <FileChangeBar
        items={fileChanges}
        onUndo={handleUndoFile}
        onAccept={handleAcceptFile}
        onKeepAll={handleKeepAll}
        onOpenDiff={(diff) => onOpenDiff?.(diff)}
      />

      {/* ask_user 提问卡片：固定在输入框上方，保证用户一定看得到 */}
      {pendingAsks.map((ask) => (
        <AskCard key={ask.requestId} ask={ask} />
      ))}

      <div className={`chat-input-wrapper${messages.length === 0 && agentMode !== "chain" ? ' centered' : ''}`}>
        {messages.length === 0 && agentMode !== "chain" && (
          <div style={{
            textAlign: "center",
            paddingBottom: 20,
            fontSize: 22,
            fontWeight: 700,
            color: "var(--fg-dim)",
            letterSpacing: 2,
            userSelect: "none",
          }}>
            CodeDash
          </div>
        )}
        {agentMode === "chain" ? (
        <ChainPanel
          currentSessionId={currentSessionId}
          onStartChain={handleStartChain}
          chainState={chainState}
          executing={executingChain}
        />
      ) : (
      <div className="chat-input-area">
        {/* @mention 插件弹出菜单 */}
        {mentionOpen && mentionPlugins.length > 0 && (
          <div
            className="mention-popup"
            style={{
              position: "absolute",
              bottom: "100%",
              left: mentionPos.x,
              marginBottom: 4,
              background: "var(--bg-lighter)",
              border: "1px solid var(--border)",
              borderRadius: 6,
              boxShadow: "0 4px 16px rgba(0,0,0,0.3)",
              minWidth: 200,
              maxHeight: 200,
              overflow: "auto",
              zIndex: 1000,
            }}
          >
            {mentionPlugins
              .filter((p) => !mentionFilter || p.name.includes(mentionFilter) || p.description.includes(mentionFilter))
              .map((p) => (
                <div
                  key={p.name}
                  className="mention-popup-item"
                  onClick={() => handleMentionSelect(p.name)}
                  style={{
                    padding: "8px 12px",
                    cursor: "pointer",
                    fontSize: 12,
                    borderBottom: "1px solid var(--border)",
                    display: "flex",
                    justifyContent: "space-between",
                    alignItems: "center",
                  }}
                  onMouseEnter={(e) => { (e.currentTarget as HTMLElement).style.background = "var(--bg)"; }}
                  onMouseLeave={(e) => { (e.currentTarget as HTMLElement).style.background = "none"; }}
                >
                  <span style={{ fontWeight: 600 }}>@{p.name}</span>
                  <span style={{ fontSize: 10, color: "var(--fg-dim)", marginLeft: 8 }}>{p.description}</span>
                </div>
              ))}
            {mentionPlugins.filter((p) => !mentionFilter || p.name.includes(mentionFilter) || p.description.includes(mentionFilter)).length === 0 && (
              <div style={{ padding: "8px 12px", fontSize: 11, color: "var(--fg-dim)" }}>
                {t("mention.noMatch")}
              </div>
            )}
          </div>
        )}
        <textarea
          className="chat-input"
          value={input}
          onChange={handleInputChange}
          onKeyDown={handleKeyDown}
          onPaste={(e) => void handlePaste(e)}
          placeholder={currentSessionActive ? t("chat.steerPlaceholder") : t("chat.inputPlaceholder")}
          rows={3}
        />
        {/* 待发送的图片：上传中/失败都在这里可见，失败项标红而不是静默消失 */}
        {attachments.length > 0 && (
          <div className="chat-attachments">
            {attachments.map((a) => (
              <div
                key={a.id}
                className={`chat-attachment${a.error ? " failed" : ""}`}
                title={a.error ?? `${a.name}（${Math.max(1, Math.round(a.size / 1024))} KB）`}
              >
                {a.dataUrl ? (
                  <img
                    src={a.dataUrl}
                    alt={a.name}
                    className="chat-attachment-thumb"
                    onClick={() => setPreviewImage(a.previewUrl || a.dataUrl)}
                    title="点击预览大图"
                  />
                ) : (
                  <span className="chat-attachment-name">{a.name}</span>
                )}
                {(a.uploading || a.error) && (
                  <span className="chat-attachment-status">{a.uploading ? "…" : "!"}</span>
                )}
                <button
                  className="chat-attachment-remove"
                  onClick={() => handleRemoveAttachment(a.id)}
                  title="移除这张图片"
                >
                  ×
                </button>
              </div>
            ))}
          </div>
        )}
      </div>
      )}
      <div className="chat-input-footer">
        {modeLock ? (
          /* 锁死的模式：只显示当前是什么模式，没有箭头也没有菜单 */
          <div
            className={`mode-select-toggle mode-${agentMode} mode-locked${compactModeSelect ? " compact" : ""}`}
            title={MODE_META[agentMode].desc}
          >
            <span className="mode-select-icon">{MODE_META[agentMode].icon}</span>
            {/* 简洁模式：只留图标，把横向空间让给输入框 */}
            {!compactModeSelect && (
              <span className="mode-select-label">{MODE_META[agentMode].label}</span>
            )}
          </div>
        ) : (
        <div className="mode-select" ref={bottomModeRef}>
            <button
              className={`mode-select-toggle mode-${agentMode}${compactModeSelect ? " compact" : ""}`}
              onClick={() => setModeMenuOpen(!modeMenuOpen)}
              title={compactModeSelect ? `${MODE_META[agentMode].label} — ${MODE_META[agentMode].desc}` : undefined}
            >
              <span className="mode-select-icon">{MODE_META[agentMode].icon}</span>
              {!compactModeSelect && (
                <>
                  <span className="mode-select-label">{MODE_META[agentMode].label}</span>
                  <span className={`mode-select-arrow ${modeMenuOpen ? "open" : ""}`}>▼</span>
                </>
              )}
            </button>
            {modeMenuOpen && (
              <div className="mode-select-menu">
                {MODE_ORDER.map((mode) => (
                  <button
                    key={mode}
                    className={`mode-select-item mode-item-${mode} ${agentMode === mode ? "active" : ""}`}
                    onClick={() => handleModeChange(mode)}
                  >
                    <span className="mode-select-item-icon">{MODE_META[mode].icon}</span>
                    <span className="mode-select-item-content">
                      <span className="mode-select-item-label">{MODE_META[mode].label}</span>
                      <span className="mode-select-item-desc">{MODE_META[mode].desc}</span>
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>
        )}

          {/* RBAC 角色选择 — Agent 模式 */}
          {agentMode === "agent" && (
            <div className="role-select">
              <button
                className="role-select-toggle"
                onClick={() => setRoleMenuOpen(!roleMenuOpen)}
              >
                <span>{rbacStore.getRole(selectedRoleId)?.name ?? "standard"}</span>
                <span className="mode-select-arrow">{roleMenuOpen ? "▼" : "▲"}</span>
              </button>
              {roleMenuOpen && (
                <div className="role-select-menu">
                  {rbacStore.getRoles().map((role) => (
                    <button
                      key={role.id}
                      className={`role-select-item ${role.id === selectedRoleId ? "active" : ""}`}
                      onClick={() => {
                        setSelectedRoleId(role.id);
                        setRoleMenuOpen(false);
                      }}
                    >
                      <span>{role.name}</span>
                      <span className="role-select-count">{role.toolNames.length}t</span>
                    </button>
                  ))}
                  <div className="role-select-footer">
                    <span className="role-select-hint">{t("chat.rbacHint")}</span>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Model 选择下拉框 — 始终显示 */}
          <div className="model-dropdown" ref={modelDropdownRef}>
            <button
              className="model-dropdown-toggle"
              onClick={() => setModelMenuOpen(!modelMenuOpen)}
              title={(() => {
                const m = models.find(m => m.name === activeModel);
                return m ? `${m.baseUrl}` : "";
              })()}
            >
              <span className="model-dropdown-label">{activeModel || "model"}</span>
              <span className="mode-dropdown-arrow">▼</span>
            </button>
            {modelMenuOpen && models.length > 0 && (
              <div className="model-dropdown-menu">
                {models.map((m) => (
                  <button
                    key={m.name}
                    className={`model-dropdown-item ${m.name === activeModel ? "active" : ""}`}
                    onClick={async () => {
                      setActiveModelState(m.name);
                      setActiveModel(m.name);
                      setModelMenuOpen(false);
                      // 强制重推：切模型必须立刻把新的 baseUrl/key 送到 agent-core
                      try { await syncActiveModelConfig(true); } catch {}
                    }}
                  >
                    {m.name}
                  </button>
                ))}
              </div>
            )}
            {modelMenuOpen && models.length === 0 && (
              <div className="model-dropdown-menu">
                <span className="model-dropdown-empty">{t("chat.emptyModels")}</span>
              </div>
            )}
          </div>

          {/* 思考强度 — DeepSeek 思考模式（thinking + reasoning_effort） */}
          <div className="thinking-dropdown" ref={thinkingDropdownRef}>
            <button
              className="model-dropdown-toggle"
              onClick={() => setThinkingMenuOpen(!thinkingMenuOpen)}
              title={t("chat.thinking.hint")}
            >
              <span className="model-dropdown-label">{t(`chat.thinking.${thinkingEffort}`)}</span>
              <span className="mode-dropdown-arrow">▼</span>
            </button>
            {thinkingMenuOpen && (
              <div className="model-dropdown-menu">
                {THINKING_EFFORTS.map((level) => (
                  <button
                    key={level}
                    className={`model-dropdown-item ${level === thinkingEffort ? "active" : ""}`}
                    onClick={() => void applyThinkingEffort(level)}
                  >
                    {t(`chat.thinking.${level}`)}
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* Token 占比环形圈 */}
          <div className="ctx-ring-wrapper" title={ctxUsage ? `${Math.round(ctxUsage.currentTokens / 1000)}k / ${Math.round(ctxUsage.maxTokens / 1000)}k context used` : ""}>
            <svg className="ctx-ring" viewBox="0 0 36 36" width="22" height="22">
              <path
                className="ctx-ring-bg"
                d="M18 2.0845
                  a 15.9155 15.9155 0 0 1 0 31.831
                  a 15.9155 15.9155 0 0 1 0 -31.831"
              />
              {ctxUsage && (
                <path
                  className="ctx-ring-fill"
                  strokeDasharray={`${(ctxUsage.currentTokens / ctxUsage.maxTokens) * 100}, 100`}
                  d="M18 2.0845
                    a 15.9155 15.9155 0 0 1 0 31.831
                    a 15.9155 15.9155 0 0 1 0 -31.831"
                />
              )}
            </svg>
          </div>

          <div className="chat-input-actions">
            {/* 添加图片：走 DeepSeek Files API，上传成功后以 file_id 随消息发送 */}
            <button
              className="chat-send compact icon-btn"
              onClick={() => void handlePickImages()}
              disabled={uploadingAttachments}
              title="添加图片（JPEG / PNG / GIF / WebP，单张 ≤64 MB）"
            >
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <rect x="3" y="3" width="18" height="18" rx="2" />
                <circle cx="8.5" cy="8.5" r="1.5" />
                <polyline points="21 15 16 10 5 21" />
              </svg>
            </button>
            {chooseMode ? (
              <>
                <button className="chat-send compact icon-btn" onClick={handleQueue} title="排队">
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><line x1="4" y1="6" x2="20" y2="6"/><line x1="4" y1="12" x2="20" y2="12"/><line x1="4" y1="18" x2="14" y2="18"/></svg>
                </button>
                <button className="chat-send compact steer-btn icon-btn" onClick={handleSteer} title="注入">
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M12 3v12M8 11l4 4 4-4M4 21h16"/></svg>
                </button>
                <button className="chat-send compact cancel-btn icon-btn" onClick={() => setChooseMode(false)} title="取消">
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><line x1="6" y1="6" x2="18" y2="18"/><line x1="18" y1="6" x2="6" y2="18"/></svg>
                </button>
              </>
            ) : (currentSessionActive && sending) ? (
              input.trim() ? (
                <button className="chat-send compact icon-btn" onClick={() => setChooseMode(true)} title="发送">
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><line x1="12" y1="19" x2="12" y2="5"/><polyline points="5 12 12 5 19 12"/></svg>
                </button>
              ) : (
                <button className="chat-send compact stop-btn icon-btn" onClick={handleStop} disabled={stopping} title="停止">
                  {stopping ? "..." : <svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor"><rect x="3" y="3" width="18" height="18" rx="3"/></svg>}
                </button>
              )
            ) : (voiceRecording ?
                <button
                  className={`chat-send compact voice-btn icon-btn${voiceFlashing ? " voice-flash" : ""}`}
                  onClick={stopStreamingVoice}
                  title="停止语音输入"
                  style={{ color: voiceFlashing ? "var(--accent)" : "#ef4444" }}
                >
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><rect x="8" y="2" width="8" height="16" rx="4"/><line x1="12" y1="20" x2="12" y2="24" stroke="currentColor" strokeWidth="2"/><line x1="6" y1="24" x2="18" y2="24" stroke="currentColor" strokeWidth="2"/></svg>
                </button>
              : canSend ?
                <button className="chat-send compact icon-btn" onClick={() => handleSend()} title="发送">
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><line x1="12" y1="19" x2="12" y2="5"/><polyline points="5 12 12 5 19 12"/></svg>
                </button>
              : (
                <button className="chat-send compact voice-btn icon-btn" onClick={startStreamingVoice} title="语音输入（点击开始，边说边识别）">
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><path d="M12 14c1.66 0 3-1.34 3-3V5c0-1.66-1.34-3-3-3S9 3.34 9 5v6c0 1.66 1.34 3 3 3z"/><path d="M17 11c0 2.76-2.24 5-5 5s-5-2.24-5-5H5c0 3.53 2.61 6.43 6 6.92V21h2v-3.08c3.39-.49 6-3.39 6-6.92h-2z"/></svg>
                </button>
              )
            )}
          </div>
        </div>
      </div>
      </>
      )}

      {/* 图片灯箱：固定定位覆盖全屏，点任意处关闭 */}
      {previewImage && (
        <div className="image-lightbox" onClick={() => setPreviewImage(null)}>
          <img src={previewImage} alt="图片预览" onClick={(e) => e.stopPropagation()} />
          <button
            className="image-lightbox-close"
            onClick={() => setPreviewImage(null)}
            title="关闭"
          >
            ×
          </button>
        </div>
      )}
    </div>
  );
}
