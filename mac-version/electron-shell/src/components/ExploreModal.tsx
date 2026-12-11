/**
 * ExploreModal — SubAgent 探索过程弹窗
 *
 * 居中弹窗，展示子Agent 的完整探索过程：
 * - trace 列表（thinking 步骤、工具调用、工具结果）
 * - 最终结论
 */

import type { ToolCallState, SubAgentTraceEntry } from "../store/agent";

interface Props {
  tc: ToolCallState;
  onClose: () => void;
}

/** 截断长文本 */
function truncate(text: string, max: number): string {
  if (text.length <= max) return text;
  return text.slice(0, max) + "...";
}

/** Trace 条目标签 */
function traceIcon(entry: SubAgentTraceEntry): string {
  switch (entry.type) {
    case "thinking":
      return "💭";
    case "tool_call":
      return "→";
    case "tool_result":
      return entry.toolStatus === "error" ? "✗" : "←";
  }
}

function traceLabel(entry: SubAgentTraceEntry): string {
  switch (entry.type) {
    case "thinking":
      return "Thinking";
    case "tool_call":
      return entry.toolName ?? "tool";
    case "tool_result":
      return (entry.toolName ?? "result") + (entry.toolStatus === "error" ? " (failed)" : "");
  }
}

export default function ExploreModal({ tc, onClose }: Props) {
  const trace = tc.trace ?? [];
  const conclusion = tc.result?.output ?? "";

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div
        className="modal-dialog explore-modal"
        onClick={(e) => e.stopPropagation()}
      >
        {/* 头部 */}
        <div className="modal-header">
          <span className="modal-title">Explore Trace</span>
          <button className="modal-close" onClick={onClose}>
            &times;
          </button>
        </div>

        {/* Trace 区域 — 使用 modal-body */}
        <div className="modal-body explore-body">
          {trace.length === 0 && (
            <div className="explore-empty">No trace entries yet...</div>
          )}
          {trace.map((entry, i) => (
            <div key={i} className={`explore-entry explore-entry-${entry.type}`}>
              <span className="explore-entry-icon">{traceIcon(entry)}</span>
              <div className="explore-entry-body">
                <span className="explore-entry-label">{traceLabel(entry)}</span>
                {entry.toolArgs && (
                  <span className="explore-entry-args">
                    {truncate(entry.toolArgs, 120)}
                  </span>
                )}
                {entry.content && (
                  <pre className="explore-entry-content">
                    {entry.content}
                  </pre>
                )}
              </div>
            </div>
          ))}
        </div>

        {/* 结论区域 */}
        {conclusion && (
          <div className="explore-conclusion">
            <div className="explore-conclusion-header">Conclusion</div>
            <pre className="explore-conclusion-text">{conclusion}</pre>
          </div>
        )}
      </div>

      <style>{`
        .explore-modal {
          width: min(900px, 92vw);
          max-height: 85vh;
          display: flex;
          flex-direction: column;
        }
        .explore-body {
          flex: 1;
          overflow-y: auto;
          display: flex;
          flex-direction: column;
          gap: 8px;
          padding: 14px 18px;
        }
        .explore-empty {
          color: var(--fg-muted);
          text-align: center;
          padding: 40px 0;
          font-style: italic;
        }
        .explore-entry {
          display: flex;
          gap: 10px;
          padding: 8px 10px;
          border-radius: 6px;
          font-size: 13px;
        }
        .explore-entry-thinking {
          background: rgba(86, 156, 214, 0.08);
        }
        .explore-entry-tool_call {
          background: rgba(206, 145, 120, 0.08);
        }
        .explore-entry-tool_result {
          background: rgba(78, 201, 176, 0.06);
        }
        .explore-entry-icon {
          flex-shrink: 0;
          width: 20px;
          text-align: center;
          font-size: 12px;
          margin-top: 1px;
        }
        .explore-entry-body {
          flex: 1;
          min-width: 0;
        }
        .explore-entry-label {
          font-weight: 600;
          color: var(--fg);
          margin-right: 8px;
        }
        .explore-entry-args {
          color: var(--fg-muted);
          font-family: var(--font-mono, monospace);
          font-size: 11px;
        }
        .explore-entry-content {
          margin: 4px 0 0;
          padding: 6px 8px;
          background: rgba(0, 0, 0, 0.25);
          border-radius: 4px;
          font-size: 12px;
          color: var(--fg-muted);
          white-space: pre-wrap;
          word-break: break-all;
          max-height: 120px;
          overflow-y: auto;
          line-height: 1.45;
        }
        .explore-conclusion {
          border-top: 1px solid var(--border);
          padding: 14px 18px;
          flex-shrink: 0;
          max-height: 40vh;
          overflow-y: auto;
        }
        .explore-conclusion-header {
          font-size: 14px;
          font-weight: 700;
          color: #4ec9b0;
          margin-bottom: 8px;
        }
        .explore-conclusion-text {
          margin: 0;
          padding: 10px 12px;
          background: rgba(78, 201, 176, 0.06);
          border: 1px solid rgba(78, 201, 176, 0.15);
          border-radius: 6px;
          font-size: 13px;
          color: var(--fg);
          white-space: pre-wrap;
          word-break: break-word;
          line-height: 1.55;
        }
      `}</style>
    </div>
  );
}