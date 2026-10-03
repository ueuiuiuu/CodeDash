import { useT, t } from "../i18n";
/**
 * ExploredSection 组件
 *
 * 三态模式：
 *   1. 区域态 (area) — 默认，Thought 和 Tool 显示在 300px 限高可滚动区内
 *   2. 展开态 (expanded) — 点击 ⤢ 按钮后，全部内容无高度限制完全展开
 *   3. 收起态 (collapsed) — 内容隐藏，仅显示头部
 *
 * 行为：
 *   - 流式期间，只有最新的一个 block（tool/thought）默认展开，之前的自动收起
 *   - 有 answer 文本输出的已完成 turn，自动展开为 expanded 态
 *   - 已完成 turn 内的所有 block 默认收起（仅展示名称/摘要）
 */

import { useState, useRef, useEffect } from "react";
import type { StreamBlock, ToolDiff, ToolCallState } from "../store/agent";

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

function toolSummary(name: string, args: string): string {
  try {
    const p = JSON.parse(args);
    if (p.description) return p.description;
    if (p.command) return `$ ${p.command}`;
    if (p.file_path) return p.file_path;
    if (p.path) return p.path;
    if (p.pattern) return `"${p.pattern}"`;
  } catch {/* ignore */}
  return "";
}

// ---- 统一行条目：Thought ----

function InlineThought({ content, defaultOpen }: { content: string; defaultOpen?: boolean }) {
  const t = useT();
  const [open, setOpen] = useState(defaultOpen ?? false);
  // 随 defaultOpen 变化同步（流式推进时新 block 默认展开）
  useEffect(() => { setOpen(defaultOpen ?? false); }, [defaultOpen]);
  const preview = content.slice(0, 80).replace(/\n/g, " ");

  return (
    <>
      <div className="ei-row" onClick={() => setOpen(!open)} style={{ cursor: "pointer" }}>
        <span className="ei-toggle">{open ? "▾" : "▸"}</span>
        <span className="ei-dot">💭</span>
        <span className="ei-label">Thought</span>
        <span className="ei-preview">{preview}</span>
      </div>
      {open && (
        <pre className="ei-body">{content}</pre>
      )}
    </>
  );
}

// ---- 统一行条目：Tool ----

function InlineToolLine({ call, onOpenDiff, defaultOpen }: { call: ToolCallState; onOpenDiff?: (diff: ToolDiff) => void; defaultOpen?: boolean }) {
  const [open, setOpen] = useState(defaultOpen ?? false);
  // 随 defaultOpen 变化同步（流式推进时新 block 默认展开，旧的收起）
  useEffect(() => { setOpen(defaultOpen ?? false); }, [defaultOpen]);
  const icon = call.status === "completed" ? "✓" : call.status === "error" ? "✗" : call.status === "running" ? "⟳" : "○";
  const summary = toolSummary(call.name, call.arguments);
  const hasResult = !!(call.result && (call.result.diff || call.result.output || call.result.error));
  const showToggle = call.status === "completed" || call.status === "error";
  const canClick = showToggle && hasResult;

  return (
    <>
      <div className="ei-row" onClick={() => canClick && setOpen(!open)} style={{ cursor: canClick ? "pointer" : "default" }}>
        <span className="ei-toggle">{canClick ? (open ? "▾" : "▸") : ""}</span>
        <span className="ei-icon" style={{ color: call.status === "completed" ? "#8c8" : call.status === "error" ? "#e88" : "var(--fg-dim)" }}>{icon}</span>
        <span className="ei-label">{toolLabel(call.name)}</span>
        {summary && <span className="ei-preview">{summary}</span>}
      </div>
      {open && hasResult && (
        <div className="ei-result">
          {call.result?.diff && onOpenDiff && (
            <div className="explored-diff-link" onClick={() => onOpenDiff(call.result!.diff!)}>{t("explored.viewDiff")} →</div>
          )}
          {call.result && !call.result.diff && (call.result.output || call.result.error) && (
            <pre className="explored-result-text">{(call.result.output || call.result.error || "").slice(0, 500)}</pre>
          )}
        </div>
      )}
    </>
  );
}

// ---- 主组件 ----

type ExploreMode = "area" | "expanded" | "collapsed";

type Props = {
  blocks: StreamBlock[];
  streaming: boolean;
  onOpenDiff?: (diff: ToolDiff) => void;
  /** 此 turn 是否有文本输出在 explored 外部 */
  hasAnswerText?: boolean;
};

export default function ExploredSection({ blocks, streaming, onOpenDiff, hasAnswerText }: Props) {
  // 有 answer 文本且非流式 → 自动 expanded，否则保持默认 area
  const [mode, setMode] = useState<ExploreMode>(
    (!streaming && hasAnswerText) ? "expanded" : "area"
  );
  // 流式开始/结束或 hasAnswerText 变化时同步 mode
  useEffect(() => {
    if (!streaming && hasAnswerText) {
      setMode((m) => m === "collapsed" ? m : "expanded");
    }
  }, [streaming, hasAnswerText]);

  const bodyRef = useRef<HTMLDivElement>(null);

  // 自动滚动到底部（流式期间，仅 area 模式，且仅当用户未手动向上滑动时）
  useEffect(() => {
    if (mode !== "collapsed" && streaming && bodyRef.current) {
      const el = bodyRef.current;
      const isAtBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 30;
      if (isAtBottom) {
        el.scrollTop = el.scrollHeight;
      }
    }
  }, [blocks, mode, streaming]);

  const toolCount = blocks.filter((b) => b.type === "tool").length;
  const thoughtCount = blocks.filter((b) => b.type === "thinking").length;
  if (toolCount === 0 && thoughtCount === 0) return null;

  // 流式期间只有最后一个 block 默认展开
  // 非流式所有 block 默认收起（仅展示名称/摘要，用户可手动展开）
  const lastIdx = blocks.length - 1;
  const isStreamingArea = streaming && mode === "area";
  const allExpanded = mode === "expanded";

  const isOpen = mode !== "collapsed";

  return (
    <div className="explored-section">
      <div className="explored-header">
        <span
          className="explored-toggle"
          onClick={() => {
            if (mode === "collapsed") {
              setMode("expanded");
            } else {
              setMode("collapsed");
            }
          }}
        >
          {isOpen ? "▾" : "▸"}
        </span>
        <span className="explored-label">Explored</span>
        <span className="explored-badge">
          {toolCount} tools{thoughtCount > 0 ? `, ${thoughtCount} thoughts` : ""}
        </span>
        {mode === "area" && (
          <span
            className="explored-expand-btn"
            title="完全展开（不再限高）"
            onClick={(e) => {
              e.stopPropagation();
              setMode("expanded");
            }}
          >
            ⤢
          </span>
        )}
      </div>
      {isOpen && (
        <div
          className="explored-body"
          ref={bodyRef}
          style={mode === "expanded" ? { maxHeight: "none", overflow: "visible", display: "block" } : undefined}
        >
          {blocks.map((b, i) => {
            // 流式时只有最新 block 展开；展开态下不默认展开任何 block（用户手动点）
            const isLatestBlock = isStreamingArea && i === lastIdx;
            const defaultOpen = isLatestBlock;
            const key = b.type === "tool" ? b.call.id : `${b.type}-${i}`;
            switch (b.type) {
              case "thinking":
                return b.content ? <InlineThought key={key} content={b.content} defaultOpen={defaultOpen} /> : null;
              case "tool":
                return <InlineToolLine key={key} call={b.call} onOpenDiff={onOpenDiff} defaultOpen={defaultOpen} />;
              default:
                return null;
            }
          })}
        </div>
      )}
    </div>
  );
}
