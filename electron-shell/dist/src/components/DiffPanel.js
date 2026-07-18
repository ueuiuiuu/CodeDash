import { jsx as _jsx, jsxs as _jsxs } from "react/jsx-runtime";
export default function DiffPanel({ diff, onClose }) {
    const rows = buildRows(diff);
    return (_jsxs("div", { className: "diff-panel", children: [_jsxs("div", { className: "diff-panel-header", children: [_jsx("span", { className: "diff-panel-path", children: diff.file_path }), _jsx("button", { className: "diff-panel-close", onClick: onClose, children: "\u00D7" })] }), _jsx("div", { className: "diff-panel-body", children: _jsx("div", { className: "diff-block", children: _jsx("div", { className: "diff-lines", children: rows.map((r, i) => (_jsxs("div", { className: `diff-line ${r.kind}`, children: [_jsx("span", { className: "diff-num", children: r.kind === "removed" ? r.num : r.kind === "context" ? r.num : "" }), _jsx("span", { className: "diff-prefix", children: r.kind === "removed" ? "-" : r.kind === "added" ? "+" : " " }), _jsx("span", { className: "diff-text", children: r.text })] }, i))) }) }) })] }));
}
function buildRows(diff) {
    const { line_start, old_lines, new_lines } = diff;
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
    return rows;
}
