import { useT } from "../i18n";
/**
 * ToolCallGroup 组件
 *
 * 将连续多个工具调用块归组显示，支持折叠/展开。
 * 折叠时显示工具名称列表，展开时逐条展示每个工具的结果。
 */

import { useState } from "react";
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

/** 从 tool arguments 中提取一句话描述 */
function toolSummary(name: string, args: string): string {
  try {
    const p = JSON.parse(args);
    if (p.description) return p.description;
    if (p.command) return `$ ${p.command}`;
    if (p.file_path) return p.file_path;
    if (p.path) return p.path;
    if (p.pattern) return `"${p.pattern}"`;
  } catch {}
  return "";
}

// ---- DiffView (内联) ----

function MiniDiffView({ diff }: { diff: ToolDiff }) {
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
      oi++; ni++; ln++;
    } else {
      if (ol !== undefined && (nl === undefined || ol !== nl)) {
        rows.push({ kind: "removed", num: ln, text: ol });
        oi++; ln++;
      }
      if (nl !== undefined && (ol === undefined || ol !== nl)) {
        rows.push({ kind: "added", num: null, text: nl });
        ni++;
      }
    }
  }

  return (
    <div style={{ fontSize: 11, fontFamily: "monospace", lineHeight: 1.5, padding: "4px 0" }}>
      <div style={{ color: "var(--fg-dim)", marginBottom: 4 }}>
        {file_path} L{line_start}
      </div>
      {rows.map((r, i) => (
        <div
          key={i}
          style={{
            background: r.kind === "removed" ? "rgba(255,100,100,0.1)" : r.kind === "added" ? "rgba(100,200,100,0.1)" : "transparent",
            color: r.kind === "removed" ? "#e88" : r.kind === "added" ? "#8c8" : "inherit",
            whiteSpace: "pre-wrap",
          }}
        >
          {r.kind === "removed" ? "-" : r.kind === "added" ? "+" : " "} {r.text}
        </div>
      ))}
    </div>
  );
}

// ---- 单个工具行（折叠行内显示） ----

function ToolLine({ call }: { call: ToolCallState }) {
  const summary = toolSummary(call.name, call.arguments);
  const icon = call.status === "completed" ? "✓" : call.status === "error" ? "✗" : "○";

  return (
    <div style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12, padding: "2px 0" }}>
      <span style={{ color: call.status === "completed" ? "#8c8" : call.status === "error" ? "#e88" : "var(--fg-dim)" }}>
        {icon}
      </span>
      <span style={{ fontWeight: 600, color: "var(--fg)" }}>{toolLabel(call.name)}</span>
      {summary && <span style={{ color: "var(--fg-dim)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
        {summary}
      </span>}
    </div>
  );
}

// ---- 主组件 ----

type Props = {
  blocks: StreamBlock[];
  onOpenDiff?: (diff: ToolDiff) => void;
};

/** 判断工具结果是否需要展示 */
function hasResult(call: ToolCallState): boolean {
  if (!call.result) return false;
  if (call.result.diff) return true;
  if (call.result.output || call.result.error) return true;
  return false;
}

export default function ToolCallGroup({ blocks, onOpenDiff }: Props) {
  const defaultExpanded = localStorage.getItem("udash_tool_output_expanded") !== "0";
  const t = useT();
  const [groupOpen, setGroupOpen] = useState(defaultExpanded);
  const [expandedTools, setExpandedTools] = useState<Set<string>>(new Set());

  const tools = blocks.filter((b): b is { type: "tool"; call: ToolCallState } => b.type === "tool");
  if (tools.length === 0) return null;

  const completed = tools.filter((t) => t.call.status === "completed").length;
  const errored = tools.filter((t) => t.call.status === "error").length;
  const hasDiffs = tools.some((t) => t.call.result?.diff != null);

  const toggleTool = (id: string) => {
    setExpandedTools((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  };

  return (
    <div className="tool-group">
      <div className="tg-header" onClick={() => setGroupOpen(!groupOpen)}>
        <span className="tg-toggle">{groupOpen ? "▾" : "▸"}</span>
        <span className="tg-label">{t("toolcall.count", { n: tools.length })}</span>
        <span className="tg-badge">
          {completed}/{tools.length}
        </span>
        {errored > 0 && (
          <span className="tg-badge" style={{ background: "rgba(255,100,100,0.15)", color: "#e88" }}>
            {errored} err
          </span>
        )}
        {hasDiffs && (
          <span className="tg-badge" style={{ background: "rgba(100,180,255,0.15)", color: "#8af" }}>
            diff
          </span>
        )}
        <span className="tg-pending">
          {tools.some((t) => t.call.status === "running") ? "执行中..." : ""}
        </span>
      </div>

      {groupOpen && (
        <div className="tg-body">
          {tools.map((t) => {
            const toolExpanded = expandedTools.has(t.call.id);
            const showToggle = t.call.status === "completed" || t.call.status === "error";

            return (
              <div key={t.call.id}>
                <div
                  className="tg-tool-row"
                  style={{ cursor: showToggle ? "pointer" : "default" }}
                  onClick={() => showToggle && toggleTool(t.call.id)}
                >
                  <ToolLine call={t.call} />
                  {showToggle && hasResult(t.call) && (
                    <span className="tg-tool-toggle">{toolExpanded ? "▾" : "▸"}</span>
                  )}
                </div>
                {toolExpanded && (
                  <div className="tg-tool-result">
                    {t.call.result?.diff && onOpenDiff && (
                      <div
                        className="tg-diff-link"
                        onClick={() => onOpenDiff(t.call.result!.diff!)}
                      >
                        查看差异 →
                      </div>
                    )}
                    {t.call.result?.diff && !onOpenDiff && (
                      <MiniDiffView diff={t.call.result.diff} />
                    )}
                    {t.call.result && !t.call.result.diff && (t.call.result.output || t.call.result.error) && (
                      <pre className="tg-result-text">
                        {(t.call.result.output || t.call.result.error || "").slice(0, 500)}
                      </pre>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}