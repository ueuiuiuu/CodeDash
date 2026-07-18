/**
 * ExploreCard — SubAgent 探索卡片
 *
 * 替代 ToolCallLine，当工具名为 subagent_explore 时渲染。
 * running 时实时展示中间 trace 和流式文本，
 * 完成后展示完整结论。
 */

import { useState } from "react";
import type { ToolCallState } from "../store/agent";
import ExploreModal from "./ExploreModal";
import MarkdownView from "./MarkdownView";

interface Props {
  tc: ToolCallState;
}

/** 从 arguments 中提取 prompt 预览 */
function promptPreview(tc: ToolCallState): string {
  if (tc.subAgentPrompt) return tc.subAgentPrompt;
  try {
    const args = JSON.parse(tc.arguments);
    const p = args.prompt ?? "";
    return p.length > 100 ? p.slice(0, 100) + "..." : p;
  } catch {
    return tc.arguments.slice(0, 100);
  }
}

function traceIcon(type: string): string {
  switch (type) {
    case "thinking": return "💭";
    case "tool_call": return "→";
    case "tool_result": return "←";
    default: return "·";
  }
}

function traceLabel(entry: { type: string; toolName?: string; toolStatus?: string }): string {
  switch (entry.type) {
    case "thinking": return "Thinking";
    case "tool_call": return entry.toolName ?? "tool";
    case "tool_result":
      return (entry.toolName ?? "result") + (entry.toolStatus === "error" ? " (failed)" : "");
    default: return entry.type;
  }
}

export default function ExploreCard({ tc }: Props) {
  const [collapsed, setCollapsed] = useState(false);
  const [modalOpen, setModalOpen] = useState(false);
  const done = tc.status === "completed" || tc.status === "error";
  const running = tc.status === "running";

  const icon =
    tc.status === "completed"
      ? "✓"
      : tc.status === "error"
        ? "✗"
        : tc.status === "running"
          ? "⟳"
          : "○";

  const preview = promptPreview(tc);
  const trace = tc.trace ?? [];
  const traceCount = trace.length;
  const conclusion = tc.result?.output ?? "";
  const streamText = tc.streamText ?? "";

  return (
    <>
      <div className={`tl-line explore-card ${tc.status}`}>
        <div
          className="tl-header"
          onClick={() => done && setCollapsed(!collapsed)}
          style={{ cursor: done ? "pointer" : "default" }}
        >
          <span className="tl-icon">{icon}</span>
          <span className="tl-name" style={{ color: "#569cd6" }}>Explore</span>
          {preview && (
            <span className="tl-arg" style={{ fontStyle: "italic" }}>
              {preview}
            </span>
          )}
          {traceCount > 0 && (
            <span className="tl-arg" style={{ opacity: 0.6 }}>
              ({traceCount} steps)
            </span>
          )}
          <span className="tl-toggle">{collapsed ? "▸" : "▾"}</span>
        </div>

        {!collapsed && (
          <div className="tl-result" onClick={(e) => e.stopPropagation()}>
            {/* 中间过程：running 时实时展示 trace */}
            {running && trace.length > 0 && (
              <div className="explore-trace-inline">
                {trace.map((entry, i) => (
                  <div key={i} className={`explore-trace-inline-entry explore-trace-inline-${entry.type}`}>
                    <span className="explore-trace-inline-icon">{traceIcon(entry.type)}</span>
                    <span className="explore-trace-inline-label">{traceLabel(entry)}</span>
                    {entry.toolArgs && (
                      <span className="explore-trace-inline-args">{entry.toolArgs}</span>
                    )}
                  </div>
                ))}
              </div>
            )}

            {/* 流式文本：running 时实时展示 */}
            {running && streamText && (
              <div className="explore-stream">
                <pre className="explore-stream-text">{streamText}</pre>
              </div>
            )}

            {/* 运行中的加载指示 */}
            {running && !streamText && trace.length === 0 && (
              <div className="explore-stream" style={{ opacity: 0.5, fontStyle: "italic" }}>
                Exploring...
              </div>
            )}

            {/* 完成后的结论 — 渲染 Markdown */}
            {done && conclusion && (
              <div className="explore-conclusion-inline">
                <div className="explore-conclusion-inline-header">📋 探索结论</div>
                <div className="explore-conclusion-inline-body">
                  <MarkdownView content={conclusion} />
                </div>
              </div>
            )}

            {traceCount > 0 && (
              <div
                className="explore-detail-link"
                onClick={() => setModalOpen(true)}
              >
                View full trace ({traceCount} steps) →
              </div>
            )}
          </div>
        )}
      </div>

      {modalOpen && (
        <ExploreModal tc={tc} onClose={() => setModalOpen(false)} />
      )}
    </>
  );
}