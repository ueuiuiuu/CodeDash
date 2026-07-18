import { jsx as _jsx, jsxs as _jsxs } from "react/jsx-runtime";
import { useState, useEffect, useRef, useCallback } from "react";
import { editorStore } from "../store/editor";
import MarkdownView from "./MarkdownView";
/** 可预览的文件扩展名 */
const PREVIEW_EXTS = new Set([".html", ".htm", ".md", ".markdown"]);
function isPreviewable(filePath) {
    const lower = filePath.toLowerCase();
    for (const ext of PREVIEW_EXTS) {
        if (lower.endsWith(ext))
            return true;
    }
    return false;
}
export default function PreviewPanel() {
    const [content, setContent] = useState("");
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState("");
    const iframeRef = useRef(null);
    const loadedFileRef = useRef("");
    const activeFile = editorStore.state.activeFile;
    const loadFile = useCallback(async (filePath) => {
        if (filePath === loadedFileRef.current)
            return;
        loadedFileRef.current = filePath;
        setError("");
        setLoading(true);
        setContent("");
        try {
            const r = await window.udash.fileRead(filePath);
            if (filePath !== loadedFileRef.current)
                return; // 文件已切换，抛弃
            if (r.content !== undefined) {
                setContent(r.content);
            }
            else {
                setError(r.error ?? "无法读取文件");
            }
        }
        catch (e) {
            if (filePath !== loadedFileRef.current)
                return;
            setError(e instanceof Error ? e.message : String(e));
        }
        finally {
            if (filePath === loadedFileRef.current)
                setLoading(false);
        }
    }, []);
    /** 监听编辑器 activeFile 变化 */
    useEffect(() => {
        if (activeFile && isPreviewable(activeFile)) {
            loadFile(activeFile);
        }
        else if (!activeFile) {
            setContent("");
            setError("");
            loadedFileRef.current = "";
        }
        return editorStore.subscribe(() => {
            const next = editorStore.state.activeFile;
            if (next && next !== loadedFileRef.current && isPreviewable(next)) {
                loadFile(next);
            }
            else if (!next) {
                setContent("");
                setError("");
                loadedFileRef.current = "";
            }
        });
    }, [activeFile, loadFile]);
    /** HTML 通过 iframe 渲染 */
    useEffect(() => {
        if (!activeFile || loading || error || !content)
            return;
        const isHtml = activeFile.toLowerCase().endsWith(".html") ||
            activeFile.toLowerCase().endsWith(".htm");
        if (!isHtml || !iframeRef.current)
            return;
        const blob = new Blob([content], { type: "text/html" });
        const url = URL.createObjectURL(blob);
        iframeRef.current.src = url;
        return () => URL.revokeObjectURL(url);
    }, [activeFile, content, loading, error]);
    const isHtml = activeFile
        ? activeFile.toLowerCase().endsWith(".html") ||
            activeFile.toLowerCase().endsWith(".htm")
        : false;
    const isMd = activeFile
        ? activeFile.toLowerCase().endsWith(".md") ||
            activeFile.toLowerCase().endsWith(".markdown")
        : false;
    return (_jsxs("div", { className: "preview-panel", children: [_jsx("div", { className: "preview-toolbar", children: _jsx("span", { className: "preview-file-path", children: activeFile || "无活动文件" }) }), _jsxs("div", { className: "preview-content", children: [!activeFile && (_jsx("div", { className: "preview-empty", children: "\u8BF7\u5728\u7F16\u8F91\u5668\u4E2D\u6253\u5F00 .html \u6216 .md \u6587\u4EF6" })), activeFile && !isPreviewable(activeFile) && (_jsx("div", { className: "preview-empty", children: "\u5F53\u524D\u6587\u4EF6\u4E0D\u652F\u6301\u9884\u89C8\uFF08\u652F\u6301 .html / .md\uFF09" })), activeFile && isPreviewable(activeFile) && loading && (_jsx("div", { className: "preview-loading", children: "Loading..." })), activeFile && isPreviewable(activeFile) && error && (_jsx("div", { className: "preview-error", children: error })), activeFile && isPreviewable(activeFile) && !loading && !error && content && (isHtml ? (_jsx("iframe", { ref: iframeRef, className: "preview-iframe", sandbox: "allow-scripts allow-same-origin", title: "Preview" })) : isMd ? (_jsx("div", { className: "preview-markdown", children: _jsx(MarkdownView, { content: content }) })) : null)] })] }));
}
