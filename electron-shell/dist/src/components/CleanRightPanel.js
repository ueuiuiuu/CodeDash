import { jsx as _jsx, jsxs as _jsxs } from "react/jsx-runtime";
import { useState, useCallback, useEffect, useRef } from "react";
import BrowserPanel from "./BrowserPanel";
import MarkdownView from "./MarkdownView";
import FileTree from "./FileTree";
import { agent } from "../store/agent";
export default function CleanRightPanel({ workspaceRoot, viewFile, onClose, fileTree = [], onSelectFile, onRefreshTree, }) {
    const [activeTab, setActiveTab] = useState("files");
    // 当 viewFile 更新时，如果是可预览类型自动切到 preview
    const lastViewFileRef = useRef(null);
    useEffect(() => {
        if (viewFile && viewFile !== lastViewFileRef.current) {
            lastViewFileRef.current = viewFile;
            if (isPreviewable(viewFile.path)) {
                setActiveTab("preview");
            }
        }
    }, [viewFile]);
    return (_jsxs("div", { className: "clean-right-panel", children: [_jsxs("div", { className: "clean-right-tabs", children: [_jsxs("div", { className: "clean-right-tab-list", children: [_jsx("button", { className: `clean-right-tab${activeTab === "files" ? " active" : ""}`, onClick: () => setActiveTab("files"), children: "\u6587\u4EF6" }), _jsx("button", { className: `clean-right-tab${activeTab === "preview" ? " active" : ""}`, onClick: () => setActiveTab("preview"), children: "\u9884\u89C8" }), _jsx("button", { className: `clean-right-tab${activeTab === "browser" ? " active" : ""}`, onClick: () => setActiveTab("browser"), children: "\u6D4F\u89C8\u5668" }), _jsx("button", { className: `clean-right-tab${activeTab === "scheduler" ? " active" : ""}`, onClick: () => setActiveTab("scheduler"), children: "\u5B9A\u65F6\u4EFB\u52A1" })] }), _jsx("button", { className: "clean-right-close", onClick: onClose, title: "\u5173\u95ED\u53F3\u4FA7\u9762\u677F", children: "\u00D7" })] }), _jsxs("div", { className: "clean-right-content", children: [activeTab === "files" && (_jsxs("div", { style: { display: "flex", height: "100%" }, children: [_jsx("div", { style: {
                                    width: 200,
                                    minWidth: 140,
                                    borderRight: "1px solid var(--border)",
                                    overflow: "auto",
                                    flexShrink: 0,
                                }, children: _jsx(FileTree, { root: workspaceRoot, tree: fileTree, onSelect: (path) => onSelectFile?.(path), onRefresh: onRefreshTree ?? (() => { }) }) }), _jsx("div", { style: { flex: 1, minWidth: 0 }, children: _jsx(FileViewer, { viewFile: viewFile }) })] })), activeTab === "preview" && (_jsx(PreviewTab, { viewFile: viewFile })), activeTab === "browser" && (_jsx("div", { className: "clean-browser-wrapper", children: _jsx(BrowserPanel, {}) })), activeTab === "scheduler" && (_jsx(SchedulerPanel, { workspaceRoot: workspaceRoot }))] })] }));
}
// ============ 可预览检测 ============
function isPreviewable(filePath) {
    const lower = filePath.toLowerCase();
    return lower.endsWith(".html") || lower.endsWith(".htm") ||
        lower.endsWith(".md") || lower.endsWith(".markdown");
}
// ============ 预览标签页 ============
function PreviewTab({ viewFile }) {
    if (!viewFile) {
        return (_jsxs("div", { className: "clean-file-empty", children: [_jsx("div", { className: "clean-file-empty-icon", children: "\uD83D\uDD0D" }), _jsx("div", { className: "clean-file-empty-text", children: "\u901A\u8FC7 Agent \u5BF9\u8BDD\u6253\u5F00 .html \u6216 .md \u6587\u4EF6\u5373\u53EF\u9884\u89C8" })] }));
    }
    if (!isPreviewable(viewFile.path)) {
        return (_jsxs("div", { className: "clean-file-empty", children: [_jsx("div", { className: "clean-file-empty-icon", children: "\u26A0\uFE0F" }), _jsx("div", { className: "clean-file-empty-text", children: "\u5F53\u524D\u6587\u4EF6\u4E0D\u652F\u6301\u9884\u89C8" }), _jsx("div", { className: "clean-file-empty-sub", children: "\u4EC5\u652F\u6301 .html \u548C .md \u6587\u4EF6" })] }));
    }
    const lower = viewFile.path.toLowerCase();
    if (lower.endsWith(".md") || lower.endsWith(".markdown")) {
        return (_jsx("div", { style: { height: "100%", overflow: "auto", padding: "12px 16px" }, children: _jsx(MarkdownView, { content: viewFile.content }) }));
    }
    // HTML: 通过 Blob URL 渲染
    return _jsx(HtmlPreview, { content: viewFile.content });
}
function HtmlPreview({ content }) {
    const iframeRef = useRef(null);
    const blobUrlRef = useRef("");
    useEffect(() => {
        const blob = new Blob([content], { type: "text/html; charset=utf-8" });
        blobUrlRef.current = URL.createObjectURL(blob);
        if (iframeRef.current) {
            iframeRef.current.src = blobUrlRef.current;
        }
        return () => {
            if (blobUrlRef.current) {
                URL.revokeObjectURL(blobUrlRef.current);
            }
        };
    }, [content]);
    return (_jsx("iframe", { ref: iframeRef, style: {
            width: "100%",
            height: "100%",
            border: "none",
            background: "#fff",
        }, sandbox: "allow-scripts allow-same-origin", title: "preview" }));
}
// ============ 只读文件查看器 ============
function FileViewer({ viewFile }) {
    if (!viewFile) {
        return (_jsxs("div", { className: "clean-file-empty", children: [_jsx("div", { className: "clean-file-empty-icon", children: "\uD83D\uDCC4" }), _jsx("div", { className: "clean-file-empty-text", children: "\u901A\u8FC7 Agent \u5BF9\u8BDD\u4E2D\u7684\u5DE5\u5177\u8C03\u7528\u7ED3\u679C\u70B9\u51FB\u6253\u5F00\u6587\u4EF6" }), _jsx("div", { className: "clean-file-empty-sub", children: "\u6587\u4EF6\u5C06\u4EE5\u53EA\u8BFB\u6A21\u5F0F\u663E\u793A" })] }));
    }
    return (_jsxs("div", { className: "clean-file-viewer", children: [_jsxs("div", { className: "clean-file-header", children: [_jsx("span", { className: "clean-file-name", children: viewFile.path.split(/[/\\]/).pop() }), _jsx("span", { className: "clean-file-path", children: viewFile.path })] }), _jsx("div", { className: "clean-file-editor", children: _jsx("pre", { className: "clean-file-code", children: viewFile.content }) })] }));
}
// ============ 定时任务面板 ============
function SchedulerPanel({ workspaceRoot }) {
    const [tasks, setTasks] = useState([]);
    const [running, setRunning] = useState(false);
    // 活跃的自动化会话: taskId → sessionId
    const [activeSessions, setActiveSessions] = useState(new Map());
    // 会话的 todos: sessionId → todos
    const [sessionTodos, setSessionTodos] = useState(new Map());
    const load = useCallback(async () => {
        try {
            const result = (await agent.request("automation/list", {
                projectPath: workspaceRoot,
            }));
            setTasks(result.tasks ?? []);
        }
        catch {
            setTasks([]);
        }
    }, [workspaceRoot]);
    // 每 3 秒刷新任务列表（更快同步）
    useEffect(() => {
        if (workspaceRoot)
            load();
        const interval = setInterval(load, 3_000);
        return () => clearInterval(interval);
    }, [workspaceRoot, load]);
    // 调度器状态轮询
    useEffect(() => {
        const poll = () => {
            agent.request("automation/status", {})
                .then((r) => setRunning(r?.running ?? false))
                .catch(() => { });
        };
        poll();
        const interval = setInterval(poll, 5_000);
        return () => clearInterval(interval);
    }, []);
    // 监听自动化事件：记录活跃会话、加载 todos
    useEffect(() => {
        const unsub = agent.onNotification("automation/task-due", (event) => {
            if (event?.type === "automation_started" && event?.taskId && event?.sessionId) {
                setActiveSessions(prev => new Map(prev).set(event.taskId, event.sessionId));
                // 轮询该会话的 todos
                const pollTodos = () => {
                    agent.request("todo/status", { sessionId: event.sessionId })
                        .then((r) => {
                        if (r?.todos) {
                            setSessionTodos(prev => new Map(prev).set(event.sessionId, r.todos));
                        }
                    })
                        .catch(() => { });
                };
                pollTodos();
                const t = setInterval(pollTodos, 5_000);
                // 30分钟后停止轮询
                setTimeout(() => clearInterval(t), 1_800_000);
            }
            if (event?.type === "automation_completed" || event?.type === "automation_failed") {
                if (event?.taskId) {
                    setActiveSessions(prev => {
                        const next = new Map(prev);
                        next.delete(event.taskId);
                        return next;
                    });
                }
            }
        });
        return unsub;
    }, []);
    const fmtNext = (t) => {
        if (!t.nextRun)
            return "—";
        const d = new Date(t.nextRun);
        const now = new Date();
        const diff = d.getTime() - now.getTime();
        if (diff < 0) {
            // 已到期的任务：如果是间隔任务，说明刚执行完，显示「即将...」
            return t.lastRun ? "下次: 计算中..." : "已到期";
        }
        if (diff < 60_000)
            return "下次: <1分";
        if (diff < 3_600_000)
            return `下次: ${Math.floor(diff / 60_000)}分`;
        if (diff < 86_400_000)
            return `下次: ${Math.floor(diff / 3_600_000)}时`;
        return `下次: ${Math.floor(diff / 86_400_000)}天`;
    };
    const enabledTasks = tasks.filter((t) => t.enabled);
    return (_jsxs("div", { className: "clean-scheduler-panel", children: [_jsxs("div", { style: {
                    padding: "8px 12px",
                    borderBottom: "1px solid var(--border)",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    flexShrink: 0,
                }, children: [_jsxs("span", { style: { fontSize: 11, fontWeight: 600, color: "var(--fg-bright)" }, children: ["\u5B9A\u65F6\u4EFB\u52A1 (", enabledTasks.length, "/", tasks.length, ")"] }), _jsx("span", { style: {
                            fontSize: 9,
                            padding: "1px 6px",
                            borderRadius: 3,
                            background: running ? "rgba(64, 192, 128, 0.15)" : "rgba(128,128,128,0.15)",
                            color: running ? "#40c080" : "var(--fg-dim)",
                        }, children: running ? "运行中" : "已停止" })] }), _jsx("div", { style: { flex: 1, overflow: "auto", padding: "8px 12px", minHeight: 0 }, children: enabledTasks.length === 0 ? (_jsx("div", { style: { fontSize: 10, color: "var(--fg-dim)", textAlign: "center", padding: 20 }, children: tasks.length === 0 ? "暂无自动化任务" : "无启用的定时任务" })) : (enabledTasks.map((t) => {
                    const sid = activeSessions.get(t.id);
                    const todos = sid ? sessionTodos.get(sid) : undefined;
                    return (_jsxs("div", { style: {
                            padding: "8px 10px",
                            marginBottom: 6,
                            borderRadius: 6,
                            background: sid ? "rgba(64,128,255,0.06)" : "var(--bg-light)",
                            border: sid ? "1px solid rgba(64,128,255,0.25)" : "1px solid var(--border)",
                        }, children: [_jsxs("div", { style: { fontSize: 11, fontWeight: 500, color: "var(--fg-bright)", marginBottom: 2 }, children: [t.name, sid && (_jsx("span", { style: { fontSize: 9, color: "#4080ff", marginLeft: 6 }, children: "\u25CF \u6267\u884C\u4E2D" }))] }), _jsxs("div", { style: { fontSize: 9, color: "var(--fg-dim)", marginBottom: 2 }, children: [t.chainTasks?.length || 0, " \u4E2A\u94FE\u4EFB\u52A1"] }), _jsxs("div", { style: {
                                    fontSize: 10,
                                    color: "var(--accent)",
                                    display: "flex",
                                    justifyContent: "space-between",
                                }, children: [_jsx("span", { children: fmtNext(t) }), t.lastRun && (_jsxs("span", { style: { fontSize: 9, color: "var(--fg-dim)" }, children: ["\u4E0A\u6B21: ", new Date(t.lastRun).toLocaleTimeString()] }))] }), todos && todos.length > 0 && (_jsx("div", { style: { marginTop: 6, borderTop: "1px solid var(--border)", paddingTop: 4 }, children: todos.map((td, i) => (_jsxs("div", { style: {
                                        fontSize: 9,
                                        color: td.status === "completed" ? "var(--accent)" :
                                            td.status === "in_progress" ? "#4080ff" : "var(--fg-dim)",
                                        padding: "1px 0",
                                        textDecoration: td.status === "completed" ? "line-through" : "none",
                                    }, children: [td.status === "completed" ? "✓" : td.status === "in_progress" ? "▶" : "○", " ", td.content] }, i))) }))] }, t.id));
                })) })] }));
}
