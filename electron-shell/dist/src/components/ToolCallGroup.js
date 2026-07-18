import { jsxs as _jsxs, jsx as _jsx } from "react/jsx-runtime";
/**
 * ToolCallGroup 组件
 *
 * 将连续多个工具调用块归组显示，支持折叠/展开。
 * 折叠时显示工具名称列表，展开时逐条展示每个工具的结果。
 */
import { useState } from "react";
// ---- 工具名称 → 中文短标签 ----
const TOOL_LABELS = {
    Bash: "执行命令",
    ReadFile: "读取文件",
    EditFile: "编辑文件",
    WriteFile: "写入文件",
    Glob: "搜索文件",
    Grep: "搜索内容",
};
function toolLabel(name) {
    return TOOL_LABELS[name] ?? name;
}
/** 从 tool arguments 中提取一句话描述 */
function toolSummary(name, args) {
    try {
        const p = JSON.parse(args);
        if (p.description)
            return p.description;
        if (p.command)
            return `$ ${p.command}`;
        if (p.file_path)
            return p.file_path;
        if (p.path)
            return p.path;
        if (p.pattern)
            return `"${p.pattern}"`;
    }
    catch { }
    return "";
}
// ---- DiffView (内联) ----
function MiniDiffView({ diff }) {
    const { file_path, line_start, old_lines, new_lines } = diff;
    const rows = [];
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
        }
        else {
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
    return (_jsxs("div", { style: { fontSize: 11, fontFamily: "monospace", lineHeight: 1.5, padding: "4px 0" }, children: [_jsxs("div", { style: { color: "var(--fg-dim)", marginBottom: 4 }, children: [file_path, " L", line_start] }), rows.map((r, i) => (_jsxs("div", { style: {
                    background: r.kind === "removed" ? "rgba(255,100,100,0.1)" : r.kind === "added" ? "rgba(100,200,100,0.1)" : "transparent",
                    color: r.kind === "removed" ? "#e88" : r.kind === "added" ? "#8c8" : "inherit",
                    whiteSpace: "pre-wrap",
                }, children: [r.kind === "removed" ? "-" : r.kind === "added" ? "+" : " ", " ", r.text] }, i)))] }));
}
// ---- 单个工具行（折叠行内显示） ----
function ToolLine({ call }) {
    const summary = toolSummary(call.name, call.arguments);
    const icon = call.status === "completed" ? "✓" : call.status === "error" ? "✗" : "○";
    return (_jsxs("div", { style: { display: "flex", alignItems: "center", gap: 6, fontSize: 12, padding: "2px 0" }, children: [_jsx("span", { style: { color: call.status === "completed" ? "#8c8" : call.status === "error" ? "#e88" : "var(--fg-dim)" }, children: icon }), _jsx("span", { style: { fontWeight: 600, color: "var(--fg)" }, children: toolLabel(call.name) }), summary && _jsx("span", { style: { color: "var(--fg-dim)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }, children: summary })] }));
}
/** 判断工具结果是否需要展示 */
function hasResult(call) {
    if (!call.result)
        return false;
    if (call.result.diff)
        return true;
    if (call.result.output || call.result.error)
        return true;
    return false;
}
export default function ToolCallGroup({ blocks, onOpenDiff }) {
    const [groupOpen, setGroupOpen] = useState(false);
    const [expandedTools, setExpandedTools] = useState(new Set());
    const tools = blocks.filter((b) => b.type === "tool");
    if (tools.length === 0)
        return null;
    const completed = tools.filter((t) => t.call.status === "completed").length;
    const errored = tools.filter((t) => t.call.status === "error").length;
    const hasDiffs = tools.some((t) => t.call.result?.diff != null);
    const toggleTool = (id) => {
        setExpandedTools((prev) => {
            const next = new Set(prev);
            if (next.has(id))
                next.delete(id);
            else
                next.add(id);
            return next;
        });
    };
    return (_jsxs("div", { className: "tool-group", children: [_jsxs("div", { className: "tg-header", onClick: () => setGroupOpen(!groupOpen), children: [_jsx("span", { className: "tg-toggle", children: groupOpen ? "▾" : "▸" }), _jsxs("span", { className: "tg-label", children: [tools.length, " \u4E2A\u5DE5\u5177\u8C03\u7528"] }), _jsxs("span", { className: "tg-badge", children: [completed, "/", tools.length] }), errored > 0 && (_jsxs("span", { className: "tg-badge", style: { background: "rgba(255,100,100,0.15)", color: "#e88" }, children: [errored, " err"] })), hasDiffs && (_jsx("span", { className: "tg-badge", style: { background: "rgba(100,180,255,0.15)", color: "#8af" }, children: "diff" })), _jsx("span", { className: "tg-pending", children: tools.some((t) => t.call.status === "running") ? "执行中..." : "" })] }), groupOpen && (_jsx("div", { className: "tg-body", children: tools.map((t) => {
                    const toolExpanded = expandedTools.has(t.call.id);
                    const showToggle = t.call.status === "completed" || t.call.status === "error";
                    return (_jsxs("div", { children: [_jsxs("div", { className: "tg-tool-row", style: { cursor: showToggle ? "pointer" : "default" }, onClick: () => showToggle && toggleTool(t.call.id), children: [_jsx(ToolLine, { call: t.call }), showToggle && hasResult(t.call) && (_jsx("span", { className: "tg-tool-toggle", children: toolExpanded ? "▾" : "▸" }))] }), toolExpanded && (_jsxs("div", { className: "tg-tool-result", children: [t.call.result?.diff && onOpenDiff && (_jsx("div", { className: "tg-diff-link", onClick: () => onOpenDiff(t.call.result.diff), children: "\u67E5\u770B\u5DEE\u5F02 \u2192" })), t.call.result?.diff && !onOpenDiff && (_jsx(MiniDiffView, { diff: t.call.result.diff })), t.call.result && !t.call.result.diff && (t.call.result.output || t.call.result.error) && (_jsx("pre", { className: "tg-result-text", children: (t.call.result.output || t.call.result.error || "").slice(0, 500) }))] }))] }, t.call.id));
                }) }))] }));
}
