import { useState, useRef, useEffect, useCallback } from "react";
import {
  agent,
  type StreamState,
  type StreamBlock,
  type ToolCallState,
  type ToolDiff,
  type QueuedItem,
} from "../store/agent";
import MarkdownView from "./MarkdownView";

// ---- 聊天消息类型 ----

type ChatMessage = {
  role: "user" | "assistant" | "error";
  blocks: StreamBlock[];
};

type Props = {
  currentSessionId?: string;
  onRefreshTree?: () => void;
};

// ---- 工具名称 → 中文短标签 ----

const TOOL_LABELS: Record<string, string> = {
  Bash: "执行命令",
  ReadFile: "读取文件",
  EditFile: "编辑文件",
  WriteFile: "写入文件",
  Glob: "搜索文件",
  Grep: "搜索内容",
};

function toolLabel(name: string): string {
  return TOOL_LABELS[name] ?? name;
}

/** 从 tool arguments 中提取一句话描述 */
function toolSummary(name: string, args: string): string {
  try {
    const p = JSON.parse(args);
    if (p.description) return p.description;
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

// ---- 子组件：工具行（Cursor 风格）+ diff ----

function ToolCallLine({ tc }: { tc: ToolCallState }) {
  const [open, setOpen] = useState(false);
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

  return (
    <div className={`tl-line ${tc.status}`}>
      <div
        className="tl-header"
        onClick={() => done && setOpen(!open)}
      >
        <span className="tl-icon">{icon}</span>
        <span className="tl-name">{toolLabel(tc.name)}</span>
        {summary && <span className="tl-arg">{summary}</span>}
        {done && <span className="tl-toggle">{open ? "▾" : "▸"}</span>}
      </div>

      {open && (
        <div className="tl-result" onClick={(e) => e.stopPropagation()}>
          {hasDiff ? (
            <DiffView diff={tc.result!.diff!} />
          ) : (
            (tc.result?.output || tc.result?.error || "").slice(0, 500)
          )}
        </div>
      )}
    </div>
  );
}

// ---- 子组件：Thought（可折叠推理） ----

function ThoughtBlock({ content }: { content: string }) {
  const [open, setOpen] = useState(false);
  const lines = content.split("\n").filter(Boolean);
  const preview = lines[0] ?? content.slice(0, 80);

  return (
    <div className="thought-block">
      <div className="thought-header" onClick={() => setOpen(!open)}>
        <span className="thought-toggle">{open ? "▼" : "▶"}</span>
        <span className="thought-label">Thought</span>
        <span className="thought-preview">{preview}</span>
      </div>
      {open && <div className="thought-body">{content}</div>}
    </div>
  );
}

// ---- 子组件：流式状态指示器 ----

function StreamIndicator({ state }: { state: StreamState }) {
  if (state.done || state.error) return null;

  // 工具执行中 / 规划中始终显示指示器，即使已有文本输出
  const isActivePhase = state.status === "executing" || state.status === "planning";
  const hasText = state.blocks.some((b) => b.type === "text" && b.content);
  if (hasText && !isActivePhase) return null;

  let hint: string;
  if (state.status === "recalling") hint = "正在检索记忆...";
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
  return (
    <div className="approval-card">
      <div className="approval-header">
        <span className="approval-icon">&#9888;</span>
        <span>批准工具执行</span>
      </div>
      <div className="approval-tool-name">
        {toolLabel(pending.toolName)}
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

// ---- 主组件 ----

export default function ChatPanel({ currentSessionId, onRefreshTree }: Props) {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState("");
  const [sending, setSending] = useState(false);
  const [isActive, setIsActive] = useState(false);
  const [queuedItems, setQueuedItems] = useState<QueuedItem[]>([]);
  const [currentStream, setCurrentStream] = useState<StreamState | null>(null);
  const [approving, setApproving] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [chooseMode, setChooseMode] = useState(false);
  const [indexingPhase, setIndexingPhase] = useState<string>("");
  const chatEndRef = useRef<HTMLDivElement>(null);
  const onRefreshTreeRef = useRef(onRefreshTree);
  useEffect(() => {
    onRefreshTreeRef.current = onRefreshTree;
  });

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

  useEffect(() => {
    setMessages([]);
    setCurrentStream(null);
    setSending(false);
    setApproving(false);

    // 加载会话历史
    if (currentSessionId) {
      loadHistory(currentSessionId);
    }
  }, [currentSessionId]);

  async function loadHistory(sessionId: string) {
    try {
      const history = await agent.getSessionHistory(sessionId);
      if (!history || history.length === 0) return;
      const msgs: ChatMessage[] = [];
      for (const item of history) {
        if (item.role === "user") {
          msgs.push({ role: "user", blocks: [{ type: "text", content: item.content }] });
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
          msgs.push({ role: "assistant", blocks });
        }
      }
      if (msgs.length > 0) {
        setMessages(msgs);
      }
    } catch {
      // 历史加载失败不影响
    }
  }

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
    chatEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages, currentStream]);

  const handleSend = useCallback(async () => {
    if (!input.trim()) return;
    if (stopping) return;

    const userMsg = input.trim();
    setInput("");
    setSending(true);
    // 立即显示 Thinking... 指示器，不等首事件到达
    setCurrentStream({ status: "thinking", blocks: [], done: false, error: null });

    setMessages((prev) => [...prev, { role: "user", blocks: [{ type: "text", content: userMsg }] }]);
    setMessages((prev) => [...prev, { role: "assistant", blocks: [] }]);

    try {
      await agent.chat(
        userMsg,
        (state) => {
          setCurrentStream(state);
          setMessages((prev) => {
            const updated = [...prev];
            const last = updated[updated.length - 1];
            if (last && last.role === "assistant") {
              if (state.error) {
                last.role = "error";
                last.blocks = [
                  { type: "text", content: state.error },
                ];
              } else {
                last.blocks = state.blocks.map((b) => {
                  if (b.type === "tool") {
                    return { ...b, call: { ...b.call } };
                  }
                  return { ...b };
                });
              }
            }
            return updated;
          });
          if (state.done) {
            setCurrentStream(null);
            setSending(false);
            onRefreshTreeRef.current?.();
          }
        },
        currentSessionId,
      );
    } catch (e) {
      const errorMsg = e instanceof Error ? e.message : String(e);
      setMessages((prev) => [
        ...prev,
        { role: "error", blocks: [{ type: "text", content: errorMsg }] },
      ]);
      setCurrentStream(null);
      setSending(false);
    }
  }, [input, stopping, currentSessionId]);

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

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      if (isActive && input.trim() && !chooseMode) {
        setChooseMode(true);
      } else {
        handleSend();
      }
    }
    if (e.key === "Escape" && chooseMode) {
      setChooseMode(false);
    }
  };

  const isLastAssistant = (i: number) =>
    i === messages.length - 1 &&
    currentStream &&
    !currentStream.done &&
    !currentStream.error;

  /** 按 type 渲染单个 block */
  const renderBlock = (block: StreamBlock, idx: number, streaming?: boolean) => {
    switch (block.type) {
      case "thinking":
        return block.content ? (
          <ThoughtBlock key={idx} content={block.content} />
        ) : null;
      case "text":
        return block.content ? (
          streaming ? (
            <pre key={idx} className="md-raw">{block.content}</pre>
          ) : (
            <MarkdownView key={idx} content={block.content} />
          )
        ) : null;
      case "tool":
        return <ToolCallLine key={idx} tc={block.call} />;
      default:
        return null;
    }
  };

  const canSend = input.trim().length > 0 && !stopping;

  return (
    <div
      className="panel"
      style={{ display: "flex", flexDirection: "column" }}
    >
      <div className="panel-header">Agent Chat</div>

      <div className="chat-messages">
        {messages.map((msg, i) => (
          <div key={i}>
            {msg.role === "user" && (
              <div className="chat-msg user">
                <div className="msg-avatar user-avatar">You</div>
                <div className="msg-bubble">{msg.blocks[0]?.type === "text" ? msg.blocks[0].content : ""}</div>
              </div>
            )}

            {msg.role === "error" && (
              <div className="chat-msg error">
                <div className="msg-avatar error-avatar">⚠️</div>
                <div className="msg-bubble error-bubble">
                  {msg.blocks[0]?.type === "text" ? msg.blocks[0].content : "Error"}
                </div>
              </div>
            )}

            {msg.role === "assistant" && (
              <div className="chat-msg assistant">
                <div className="msg-avatar assistant-avatar">AI</div>
                <div className="msg-body">
                  {msg.blocks.map((b, j) => renderBlock(b, j, isLastAssistant(i)))}

                  {isLastAssistant(i) && currentStream && (
                    <StreamIndicator state={currentStream} />
                  )}

                  {isLastAssistant(i) &&
                    currentStream?.status === "awaiting_approval" &&
                    currentStream?.pendingApproval && (
                      <ApprovalCard
                        pending={currentStream.pendingApproval}
                        onApprove={handleApprove}
                        onReject={handleReject}
                        approving={approving}
                      />
                    )}
                </div>
              </div>
            )}
          </div>
        ))}
        <div ref={chatEndRef} />
      </div>

      {/* 排队消息提示 */}
      {queuedItems.length > 0 && (
        <div className="queue-area">
          {queuedItems.map((item) => (
            <div key={item.id} className="queue-item">
              <span className="queue-label">排队中...</span>
              <span className="queue-text" title={item.message}>
                {item.message.length > 40 ? item.message.slice(0, 40) + "..." : item.message}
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

      <div className="chat-input-area">
        <textarea
          className="chat-input"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={handleKeyDown}
          placeholder={isActive ? "输入补充提示词，Enter 选择排队/注入 ..." : "输入消息，Enter 发送..."}
          rows={3}
        />
        {chooseMode ? (
          <>
            <button className="chat-send queue-btn" onClick={handleQueue}>排队</button>
            <button className="chat-send steer-btn" onClick={handleSteer}>注入</button>
            <button className="chat-send cancel-btn" onClick={() => setChooseMode(false)}>取消</button>
          </>
        ) : isActive ? (
          input.trim() ? (
            <button
              className="chat-send"
              onClick={() => setChooseMode(true)}
            >
              发送
            </button>
          ) : (
            <button
              className="chat-send stop-btn"
              onClick={handleStop}
              disabled={stopping}
            >
              {stopping ? "..." : "停止"}
            </button>
          )
        ) : (
          <button
            className="chat-send"
            onClick={handleSend}
            disabled={!canSend}
          >
            发送
          </button>
        )}
      </div>
    </div>
  );
}
