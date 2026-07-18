import { jsx as _jsx, jsxs as _jsxs } from "react/jsx-runtime";
export default function FileChangeBar({ items, onUndo, onAccept, onKeepAll, onOpenDiff }) {
    const pending = items.filter((it) => !it.accepted);
    if (pending.length === 0)
        return null;
    return (_jsx("div", { className: "file-change-bar", children: pending.map((item) => (_jsxs("div", { className: "fcb-row", children: [_jsx("span", { className: "fcb-file", onClick: () => onOpenDiff(item.diff), title: "\u70B9\u51FB\u67E5\u770B\u5B8C\u6574 diff", children: item.diff.file_path }), _jsxs("span", { className: "fcb-stats", children: [_jsxs("span", { className: "fcb-added", children: ["+", item.diff.new_lines.length] }), " ", _jsxs("span", { className: "fcb-removed", children: ["-", item.diff.old_lines.length] })] }), _jsxs("span", { className: "fcb-actions", children: [_jsx("button", { className: "fcb-btn fcb-undo", onClick: () => onUndo(item), title: "\u56DE\u9000\u6B64\u6587\u4EF6\u53D8\u66F4", children: "undo" }), _jsx("button", { className: "fcb-btn fcb-accept", onClick: () => onAccept(item), title: "\u63A5\u53D7\u6B64\u6587\u4EF6\u53D8\u66F4", children: "accept" }), _jsx("button", { className: "fcb-btn fcb-keep", onClick: onKeepAll, title: "\u4E00\u6B21\u6027\u63A5\u53D7\u5168\u90E8\u6587\u4EF6\u53D8\u66F4", children: "Keep" })] })] }, item.id))) }));
}
