import { jsx as _jsx, Fragment as _Fragment, jsxs as _jsxs } from "react/jsx-runtime";
/**
 * 轻量 Markdown 渲染组件
 *
 * 按行解析并渲染为 React 元素，支持：
 *  表格、代码块、行内代码、标题、粗体、斜体、链接、无序/有序列表、段落
 */
import { useMemo } from "react";
import katex from "katex";
import "katex/dist/katex.min.css";
// ---- 行内解析 ----
function parseInline(text) {
    const tokens = [];
    let i = 0;
    let safety = 0;
    const SAFETY_LIMIT = Math.max(text.length * 3, 1000);
    while (i < text.length) {
        if (++safety > SAFETY_LIMIT) {
            // 安全阀：遇到意外死循环时吞掉剩余文本
            tokens.push({ type: "text", text: text.slice(i) });
            break;
        }
        // 粗体 **text**
        if (text[i] === "*" && text[i + 1] === "*") {
            const end = text.indexOf("**", i + 2);
            if (end > i) {
                tokens.push({ type: "bold", children: parseInline(text.slice(i + 2, end)) });
                i = end + 2;
                continue;
            }
        }
        // 斜体 *text*（不匹配 **）
        if (text[i] === "*" && text[i + 1] !== "*" && text[i + 1] !== " ") {
            const end = text.indexOf("*", i + 1);
            if (end > i) {
                tokens.push({ type: "italic", children: parseInline(text.slice(i + 1, end)) });
                i = end + 1;
                continue;
            }
        }
        // 行内代码 `text`
        if (text[i] === "`") {
            const end = text.indexOf("`", i + 1);
            if (end > i) {
                tokens.push({ type: "code", text: text.slice(i + 1, end) });
                i = end + 1;
                continue;
            }
        }
        // 链接 [text](url)
        if (text[i] === "[") {
            const closeBracket = text.indexOf("](", i);
            const closeParen = closeBracket > i ? text.indexOf(")", closeBracket + 2) : -1;
            if (closeBracket > i && closeParen > closeBracket) {
                const linkText = text.slice(i + 1, closeBracket);
                const href = text.slice(closeBracket + 2, closeParen);
                tokens.push({ type: "link", text: linkText, href });
                i = closeParen + 1;
                continue;
            }
        }
        // 行内数学公式 \(formula\)
        if (text[i] === "\\" && text[i + 1] === "(") {
            const end = text.indexOf("\\)", i + 2);
            if (end > i) {
                tokens.push({ type: "math", formula: text.slice(i + 2, end) });
                i = end + 2;
                continue;
            }
        }
        // 普通文本：累积到下一个特殊字符
        let j = i;
        while (j < text.length) {
            if (text[j] === "*" || text[j] === "`" || text[j] === "[")
                break;
            j++;
        }
        if (j > i) {
            tokens.push({ type: "text", text: text.slice(i, j) });
            i = j;
        }
        else {
            // 遇到未匹配的特殊字符（流式输出时语法不完整），原样消费避免死循环
            // 注意：反斜杠开头的特殊序列（如 \( \) \[ \]）在此已处理，不会落入此分支
            if (text[i] === "\\") {
                // 吞掉未匹配的反斜杠及下一个字符，避免死循环
                tokens.push({ type: "text", text: text.slice(i, i + 2) });
                i += 2;
            }
            else {
                tokens.push({ type: "text", text: text[i] });
                i++;
            }
        }
    }
    return tokens;
}
// ---- 块级解析 ----
function parseBlocks(lines) {
    const nodes = [];
    let i = 0;
    let safety = 0;
    const SAFETY_LIMIT = Math.max(lines.length * 3, 1000);
    while (i < lines.length) {
        if (++safety > SAFETY_LIMIT)
            break;
        const line = lines[i];
        // 空行跳过
        if (line.trim() === "") {
            i++;
            continue;
        }
        // 代码块 ```lang ... ```
        if (line.trim().startsWith("```")) {
            const lang = line.trim().slice(3).trim();
            const codeLines = [];
            i++;
            while (i < lines.length && !lines[i].trim().startsWith("```")) {
                codeLines.push(lines[i]);
                i++;
            }
            nodes.push({ type: "code_block", lang, code: codeLines.join("\n") });
            i++; // skip closing ```
            continue;
        }
        // 块级数学公式 \[ ... \]
        if (line.trim().startsWith("\\[")) {
            const formulaLines = [];
            const sameLineClose = line.indexOf("\\]", 2);
            if (sameLineClose > 0) {
                formulaLines.push(line.slice(2, sameLineClose).trim());
                i++;
            }
            else {
                i++; // skip opening \[
                while (i < lines.length && !lines[i].includes("\\]")) {
                    formulaLines.push(lines[i]);
                    i++;
                }
                if (i < lines.length) {
                    const closeIdx = lines[i].indexOf("\\]");
                    formulaLines.push(lines[i].slice(0, closeIdx));
                    i++;
                }
            }
            nodes.push({ type: "math_block", formula: formulaLines.join("\n") });
            continue;
        }
        // 表格 | ... |
        if (line.trim().startsWith("|") && line.trim().endsWith("|")) {
            const tableLines = [];
            while (i < lines.length && lines[i].trim().startsWith("|") && lines[i].trim().endsWith("|")) {
                tableLines.push(lines[i].trim());
                i++;
            }
            if (tableLines.length >= 2) {
                const parseRow = (l) => l
                    .split("|")
                    .slice(1, -1)
                    .map((c) => parseInline(c.trim()));
                const head = parseRow(tableLines[0]);
                const body = [];
                // 跳过分隔行 |---|----|
                let startBody = 1;
                if (tableLines[1].match(/^\|[\s\-:]+\|[\s\-:|]*$/)) {
                    startBody = 2;
                }
                for (let r = startBody; r < tableLines.length; r++) {
                    body.push(parseRow(tableLines[r]));
                }
                if (head.length > 0) {
                    nodes.push({ type: "table", head, body });
                }
            }
            continue;
        }
        // 标题
        const headerMatch = line.match(/^(#{1,6})\s+(.+)/);
        if (headerMatch) {
            const level = `h${headerMatch[1].length}`;
            nodes.push({ type: level, children: parseInline(headerMatch[2]) });
            i++;
            continue;
        }
        // 水平线
        if (/^(-{3,}|_{3,}|\*{3,})\s*$/.test(line.trim())) {
            nodes.push({ type: "hr" });
            i++;
            continue;
        }
        // 无序列表
        if (/^\s*[\-\*\+]\s+/.test(line)) {
            const items = [];
            while (i < lines.length && /^\s*[\-\*\+]\s+/.test(lines[i])) {
                items.push(parseInline(lines[i].replace(/^\s*[\-\*\+]\s+/, "")));
                i++;
            }
            nodes.push({ type: "ul", items });
            continue;
        }
        // 有序列表
        if (/^\s*\d+\.\s+/.test(line)) {
            const items = [];
            while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
                items.push(parseInline(lines[i].replace(/^\s*\d+\.\s+/, "")));
                i++;
            }
            nodes.push({ type: "ol", items });
            continue;
        }
        // 引用
        if (line.startsWith(">")) {
            const quoteLines = [];
            while (i < lines.length && lines[i].startsWith(">")) {
                quoteLines.push(lines[i].replace(/^>\s?/, ""));
                i++;
            }
            nodes.push({ type: "blockquote", children: parseInline(quoteLines.join("\n")) });
            continue;
        }
        // 段落：收集连续非空非特殊行
        const paraLines = [];
        while (i < lines.length &&
            lines[i].trim() !== "" &&
            !lines[i].trim().startsWith("```") &&
            !lines[i].trim().startsWith("|") &&
            !/^(#{1,6})\s/.test(lines[i]) &&
            !/^(-{3,}|_{3,}|\*{3,})\s*$/.test(lines[i].trim()) &&
            !/^\s*[\-\*\+]\s+/.test(lines[i]) &&
            !/^\s*\d+\.\s+/.test(lines[i]) &&
            !lines[i].startsWith(">")) {
            paraLines.push(lines[i]);
            i++;
        }
        if (paraLines.length > 0) {
            const inlineTokens = [];
            for (let p = 0; p < paraLines.length; p++) {
                if (p > 0)
                    inlineTokens.push({ type: "br" });
                inlineTokens.push(...parseInline(paraLines[p]));
            }
            nodes.push({ type: "p", children: inlineTokens });
        }
    }
    return nodes;
}
// ---- 渲染 ----
/** KaTeX 渲染辅助，捕获异常时回退到原始公式文本 */
function renderMath(formula) {
    try {
        return katex.renderToString(formula, {
            throwOnError: false,
            strict: false,
            trust: true,
        });
    }
    catch {
        return formula;
    }
}
function RenderInline({ tokens }) {
    return (_jsx(_Fragment, { children: tokens.map((t, i) => {
            switch (t.type) {
                case "text":
                    return _jsx("span", { children: t.text }, i);
                case "bold":
                    return (_jsx("strong", { children: _jsx(RenderInline, { tokens: t.children }) }, i));
                case "italic":
                    return (_jsx("em", { children: _jsx(RenderInline, { tokens: t.children }) }, i));
                case "code":
                    return _jsx("code", { className: "md-inline-code", children: t.text }, i);
                case "link":
                    return (_jsx("a", { href: t.href, target: "_blank", rel: "noopener noreferrer", className: "md-link", children: t.text }, i));
                case "br":
                    return _jsx("br", {}, i);
                case "math":
                    return (_jsx("span", { className: "md-math", dangerouslySetInnerHTML: { __html: renderMath(t.formula) } }, i));
                default:
                    return null;
            }
        }) }));
}
function RenderNode({ node }) {
    switch (node.type) {
        case "h1":
            return _jsx("h1", { className: "md-h1", children: _jsx(RenderInline, { tokens: node.children }) });
        case "h2":
            return _jsx("h2", { className: "md-h2", children: _jsx(RenderInline, { tokens: node.children }) });
        case "h3":
            return _jsx("h3", { className: "md-h3", children: _jsx(RenderInline, { tokens: node.children }) });
        case "h4":
            return _jsx("h4", { className: "md-h4", children: _jsx(RenderInline, { tokens: node.children }) });
        case "h5":
            return _jsx("h5", { className: "md-h5", children: _jsx(RenderInline, { tokens: node.children }) });
        case "h6":
            return _jsx("h6", { className: "md-h6", children: _jsx(RenderInline, { tokens: node.children }) });
        case "p":
            return _jsx("p", { className: "md-p", children: _jsx(RenderInline, { tokens: node.children }) });
        case "code_block":
            return (_jsxs("div", { className: "md-code-block", children: [node.lang && _jsx("div", { className: "md-code-lang", children: node.lang }), _jsx("pre", { children: _jsx("code", { children: node.code }) })] }));
        case "ul":
            return (_jsx("ul", { className: "md-ul", children: node.items.map((item, i) => (_jsx("li", { children: _jsx(RenderInline, { tokens: item }) }, i))) }));
        case "ol":
            return (_jsx("ol", { className: "md-ol", children: node.items.map((item, i) => (_jsx("li", { children: _jsx(RenderInline, { tokens: item }) }, i))) }));
        case "table":
            return (_jsx("div", { className: "md-table-wrap", children: _jsxs("table", { className: "md-table", children: [_jsx("thead", { children: _jsx("tr", { children: node.head.map((cell, ci) => (_jsx("th", { children: _jsx(RenderInline, { tokens: cell }) }, ci))) }) }), _jsx("tbody", { children: node.body.map((row, ri) => (_jsx("tr", { children: row.map((cell, ci) => (_jsx("td", { children: _jsx(RenderInline, { tokens: cell }) }, ci))) }, ri))) })] }) }));
        case "hr":
            return _jsx("hr", { className: "md-hr" });
        case "math_block":
            return (_jsx("div", { className: "md-math-block", dangerouslySetInnerHTML: { __html: renderMath(node.formula) } }));
        case "blockquote":
            return (_jsx("blockquote", { className: "md-blockquote", children: _jsx(RenderInline, { tokens: node.children }) }));
        default:
            return null;
    }
}
export default function MarkdownView({ content }) {
    const nodes = useMemo(() => {
        if (!content)
            return [];
        const lines = content.split("\n");
        return parseBlocks(lines);
    }, [content]);
    return (_jsx("div", { className: "markdown-view", children: nodes.map((node, i) => (_jsx(RenderNode, { node: node }, i))) }));
}
