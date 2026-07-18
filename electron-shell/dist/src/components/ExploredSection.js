import { jsx as _jsx, jsxs as _jsxs, Fragment as _Fragment } from "react/jsx-runtime";
/**
 * ExploredSection 组件
 *
 * 三态模式：
 *   1. 区域态 (area) — 默认，Thought 和 Tool 显示在 300px 限高可滚动区内
 *   2. 展开态 (expanded) — 点击 ⤢ 按钮后，全部内容无高度限制完全展开
 *   3. 收起态 (collapsed) — 内容隐藏，仅显示头部
 *
 * 状态转换：
 *   area ──点击 ⤢──→ expanded ──点击▼──→ collapsed ──点击▶──→ expanded
 *   area ──点击▼──→ collapsed ──点击▶──→ expanded
 *   一旦离开 area 态，永不返回。
 */
import { useState, useRef, useEffect } from "react";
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
    catch { /* ignore */ }
    return "";
}
// ---- 统一行条目：Thought ----
function InlineThought({ content, defaultOpen }) {
    const [open, setOpen] = useState(defaultOpen ?? false);
    const preview = content.slice(0, 80).replace(/\n/g, " ");
    return (_jsxs(_Fragment, { children: [_jsxs("div", { className: "ei-row", onClick: () => setOpen(!open), style: { cursor: "pointer" }, children: [_jsx("span", { className: "ei-toggle", children: open ? "▾" : "▸" }), _jsx("span", { className: "ei-dot", children: "\uD83D\uDCAD" }), _jsx("span", { className: "ei-label", children: "Thought" }), _jsx("span", { className: "ei-preview", children: preview })] }), open && (_jsx("pre", { className: "ei-body", children: content }))] }));
}
// ---- 统一行条目：Tool ----
function InlineToolLine({ call, onOpenDiff, defaultOpen }) {
    const [open, setOpen] = useState(defaultOpen ?? false);
    const icon = call.status === "completed" ? "✓" : call.status === "error" ? "✗" : call.status === "running" ? "⟳" : "○";
    const summary = toolSummary(call.name, call.arguments);
    const hasResult = !!(call.result && (call.result.diff || call.result.output || call.result.error));
    const showToggle = call.status === "completed" || call.status === "error";
    const canClick = showToggle && hasResult;
    return (_jsxs(_Fragment, { children: [_jsxs("div", { className: "ei-row", onClick: () => canClick && setOpen(!open), style: { cursor: canClick ? "pointer" : "default" }, children: [_jsx("span", { className: "ei-toggle", children: canClick ? (open ? "▾" : "▸") : "" }), _jsx("span", { className: "ei-icon", style: { color: call.status === "completed" ? "#8c8" : call.status === "error" ? "#e88" : "var(--fg-dim)" }, children: icon }), _jsx("span", { className: "ei-label", children: toolLabel(call.name) }), summary && _jsx("span", { className: "ei-preview", children: summary })] }), open && hasResult && (_jsxs("div", { className: "ei-result", children: [call.result?.diff && onOpenDiff && (_jsx("div", { className: "explored-diff-link", onClick: () => onOpenDiff(call.result.diff), children: "\u67E5\u770B\u5DEE\u5F02 \u2192" })), call.result && !call.result.diff && (call.result.output || call.result.error) && (_jsx("pre", { className: "explored-result-text", children: (call.result.output || call.result.error || "").slice(0, 500) }))] }))] }));
}
export default function ExploredSection({ blocks, streaming, onOpenDiff }) {
    const [mode, setMode] = useState("area");
    const bodyRef = useRef(null);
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
    if (toolCount === 0 && thoughtCount === 0)
        return null;
    // 流式期间最后 1 个 block 默认展开（仅 area 模式流式时）
    // 展开态下全部默认展开
    const lastIdx = blocks.length - 1;
    const isStreamingArea = streaming && mode === "area";
    const allExpanded = mode === "expanded";
    const isOpen = mode !== "collapsed";
    return (_jsxs("div", { className: "explored-section", children: [_jsxs("div", { className: "explored-header", children: [_jsx("span", { className: "explored-toggle", onClick: () => {
                            if (mode === "collapsed") {
                                // 收起态 → 展开态（永不回到 area）
                                setMode("expanded");
                            }
                            else {
                                // area 或 expanded → 收起
                                setMode("collapsed");
                            }
                        }, children: isOpen ? "▾" : "▸" }), _jsx("span", { className: "explored-label", children: "Explored" }), _jsxs("span", { className: "explored-badge", children: [toolCount, " tools", thoughtCount > 0 ? `, ${thoughtCount} thoughts` : ""] }), mode === "area" && (_jsx("span", { className: "explored-expand-btn", title: "\u5B8C\u5168\u5C55\u5F00\uFF08\u4E0D\u518D\u9650\u9AD8\uFF09", onClick: (e) => {
                            e.stopPropagation();
                            setMode("expanded");
                        }, children: "\u2922" }))] }), isOpen && (_jsx("div", { className: "explored-body", ref: bodyRef, style: mode === "expanded" ? { maxHeight: "none", overflow: "visible", display: "block" } : undefined, children: blocks.map((b, i) => {
                    const isLatestBlock = isStreamingArea && i === lastIdx;
                    const defaultOpen = allExpanded || isLatestBlock;
                    const key = b.type === "tool" ? b.call.id : `${b.type}-${i}`;
                    switch (b.type) {
                        case "thinking":
                            return b.content ? _jsx(InlineThought, { content: b.content, defaultOpen: defaultOpen }, key) : null;
                        case "tool":
                            return _jsx(InlineToolLine, { call: b.call, onOpenDiff: onOpenDiff, defaultOpen: defaultOpen }, key);
                        default:
                            return null;
                    }
                }) }))] }));
}
