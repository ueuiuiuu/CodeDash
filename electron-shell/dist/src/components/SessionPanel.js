import { jsx as _jsx, jsxs as _jsxs } from "react/jsx-runtime";
import { useState, useEffect, useCallback, useRef, useMemo } from "react";
import { agent } from "../store/agent";
function timeLabel(ts) {
    const d = new Date(ts);
    const now = new Date();
    const diff = now.getTime() - d.getTime();
    if (diff < 60_000)
        return "just now";
    if (diff < 3_600_000)
        return `${Math.floor(diff / 60_000)}m ago`;
    if (diff < 86_400_000)
        return `${Math.floor(diff / 3_600_000)}h ago`;
    return d.toLocaleDateString();
}
function nextUntitledNumber(sessions) {
    let max = 0;
    for (const s of sessions) {
        const m = (s.title || "").match(/^Untitled(\d+)$/);
        if (m) {
            const n = parseInt(m[1], 10);
            if (n > max)
                max = n;
        }
    }
    return max + 1;
}
export default function SessionPanel({ onClose, currentSessionId, onSelectSession, workspaceRoot, isActive, }) {
    const [sessions, setSessions] = useState([]);
    const [loading, setLoading] = useState(false);
    const [compressionMode, setCompressionMode] = useState("async");
    // 行内编辑
    const [editingId, setEditingId] = useState(null);
    const [editValue, setEditValue] = useState("");
    const editInputRef = useRef(null);
    // "..." 菜单
    const [menuId, setMenuId] = useState(null);
    const [summarizing, setSummarizing] = useState(new Set());
    // 置顶会话
    const [pinned, setPinned] = useState(new Set());
    const load = useCallback(async () => {
        try {
            const result = await agent.listSessions(workspaceRoot || undefined);
            setSessions(result.sessions ?? []);
        }
        catch {
            // agent-core 未就绪
        }
    }, [workspaceRoot]);
    useEffect(() => {
        load();
    }, [load]);
    // 置顶优先，其余按创建时间降序
    const sortedSessions = useMemo(() => {
        return [...sessions].sort((a, b) => {
            const aPinned = pinned.has(a.id);
            const bPinned = pinned.has(b.id);
            if (aPinned && !bPinned)
                return -1;
            if (!aPinned && bPinned)
                return 1;
            return b.createdAt - a.createdAt;
        });
    }, [sessions, pinned]);
    const handleCreate = async () => {
        setLoading(true);
        try {
            const result = await agent.createSession(workspaceRoot, compressionMode);
            if (result.sessionId) {
                const allSessions = await agent.listSessions(workspaceRoot || undefined);
                const untitledN = nextUntitledNumber(allSessions.sessions ?? []);
                agent.request("session/title", { sessionId: result.sessionId, title: `Untitled${untitledN}` }).catch(() => { });
                await load();
                onSelectSession(result.sessionId);
            }
        }
        catch (e) {
            console.error("create session failed", e);
        }
        finally {
            setLoading(false);
        }
    };
    const handleDelete = async (sessionId, e) => {
        e.stopPropagation();
        setMenuId(null);
        try {
            await agent.deleteSession(sessionId);
            if (sessionId === currentSessionId && sessions.length > 1) {
                const remaining = sessions.filter((s) => s.id !== sessionId);
                onSelectSession(remaining[0].id);
            }
            await load();
        }
        catch (e) {
            console.error("delete failed", e);
        }
    };
    const handleSummarize = async (sessionId) => {
        setMenuId(null);
        setSummarizing((prev) => new Set(prev).add(sessionId));
        try {
            await agent.generateSessionTitle(sessionId);
            await load();
        }
        catch (e) {
            console.error("summarize failed", e);
        }
        finally {
            setSummarizing((prev) => {
                const next = new Set(prev);
                next.delete(sessionId);
                return next;
            });
        }
    };
    const startRename = (s) => {
        setMenuId(null);
        setEditingId(s.id);
        setEditValue(s.title || "");
        setTimeout(() => editInputRef.current?.focus(), 0);
    };
    const handlePin = (sessionId) => {
        setMenuId(null);
        setPinned((prev) => {
            const next = new Set(prev);
            if (next.has(sessionId)) {
                next.delete(sessionId);
            }
            else {
                next.add(sessionId);
            }
            return next;
        });
    };
    const confirmRename = async () => {
        if (!editingId)
            return;
        const newTitle = editValue.trim();
        try {
            await agent.request("session/title", { sessionId: editingId, title: newTitle || "Untitled" });
            await load();
        }
        catch {
            // ignore
        }
        setEditingId(null);
    };
    const cancelRename = () => {
        setEditingId(null);
    };
    // ESC 关闭（Monaco 编辑器内不拦截，让编辑器自己处理 Find Widget 等）
    useEffect(() => {
        const onKey = (e) => {
            if (e.key === "Escape") {
                const target = e.target;
                if (target?.closest?.(".monaco-editor"))
                    return;
                if (menuId)
                    setMenuId(null);
                else if (editingId)
                    cancelRename();
                else
                    onClose();
            }
        };
        window.addEventListener("keydown", onKey);
        return () => window.removeEventListener("keydown", onKey);
    }, [onClose, editingId, menuId]);
    // 点击外部关闭菜单
    useEffect(() => {
        if (!menuId)
            return;
        const handler = (e) => {
            const target = e.target;
            if (!target.closest(".session-dropdown-menu")) {
                setMenuId(null);
            }
        };
        document.addEventListener("mousedown", handler);
        return () => document.removeEventListener("mousedown", handler);
    }, [menuId]);
    return (_jsxs("div", { className: "settings-page", children: [_jsxs("div", { className: "settings-page-header", children: [_jsx("h2", { children: "Sessions" }), _jsx("button", { className: "tb-btn", onClick: onClose, children: "Close" })] }), _jsxs("div", { className: "settings-page-body", children: [_jsxs("div", { style: { marginBottom: 12, display: "flex", gap: 8, alignItems: "center", flexShrink: 0 }, children: [_jsxs("select", { value: compressionMode, onChange: (e) => setCompressionMode(e.target.value), style: {
                                    background: "var(--accent)",
                                    color: "#fff",
                                    border: "1px solid var(--accent)",
                                    borderRadius: 6,
                                    padding: "6px 10px",
                                    fontSize: 12,
                                    flex: 1,
                                }, children: [_jsx("option", { value: "async", children: "\u5F02\u6B65\u6A21\u5F0F (Hot/Warm/Cold \u5206\u5C42 + \u540E\u53F0\u6458\u8981)" }), _jsx("option", { value: "sync", children: "\u540C\u6B65\u6A21\u5F0F (\u5168 Hot \u00B7 90% \u963B\u585E\u538B\u7F29)" })] }), _jsx("button", { className: "settings-save", onClick: handleCreate, disabled: loading, style: { flexShrink: 0 }, children: loading ? "Creating..." : "+ New Session" })] }), sortedSessions.length === 0 && (_jsx("div", { style: { padding: 16, color: "var(--fg-dim)", fontSize: 12, textAlign: "center" }, children: "No sessions yet for this project" })), _jsx("div", { style: { flex: 1, overflowY: "auto", minHeight: 0 }, children: sortedSessions.map((s) => (_jsx("div", { className: "session-row", style: {
                                border: `1px solid ${s.id === currentSessionId ? "var(--accent)" : "var(--border)"}`,
                                borderRadius: 6,
                                background: "var(--bg-light)",
                                marginBottom: 6,
                            }, children: _jsxs("div", { style: {
                                    display: "flex",
                                    alignItems: "center",
                                    padding: "10px 12px",
                                    cursor: isActive ? "default" : "pointer",
                                    gap: 8,
                                    opacity: isActive && s.id !== currentSessionId ? 0.5 : 1,
                                }, onClick: () => {
                                    if (isActive)
                                        return;
                                    if (s.id !== currentSessionId) {
                                        onSelectSession(s.id);
                                    }
                                }, children: [_jsx("span", { style: {
                                            width: 8,
                                            height: 8,
                                            borderRadius: "50%",
                                            flexShrink: 0,
                                            background: s.id === currentSessionId ? "var(--accent)" : "var(--fg-dim)",
                                        } }), _jsx("div", { style: { flex: 1, minWidth: 0 }, children: editingId === s.id ? (_jsxs("div", { style: { display: "flex", alignItems: "center", gap: 6 }, children: [_jsx("input", { ref: editInputRef, value: editValue, onChange: (e) => setEditValue(e.target.value), onKeyDown: (e) => {
                                                        if (e.key === "Enter")
                                                            confirmRename();
                                                        if (e.key === "Escape") {
                                                            cancelRename();
                                                            e.stopPropagation();
                                                        }
                                                    }, onClick: (e) => e.stopPropagation(), style: {
                                                        background: "var(--bg-raised)",
                                                        color: "var(--fg-bright)",
                                                        border: "1px solid var(--accent)",
                                                        borderRadius: 4,
                                                        padding: "2px 6px",
                                                        fontSize: 13,
                                                        flex: 1,
                                                        minWidth: 0,
                                                    } }), _jsx("button", { onClick: (e) => { e.stopPropagation(); confirmRename(); }, style: {
                                                        background: "var(--accent)",
                                                        color: "#fff",
                                                        border: "none",
                                                        borderRadius: 4,
                                                        padding: "2px 8px",
                                                        fontSize: 11,
                                                        cursor: "pointer",
                                                        flexShrink: 0,
                                                    }, children: "\u786E\u8BA4" }), _jsx("button", { onClick: (e) => { e.stopPropagation(); cancelRename(); }, style: {
                                                        background: "var(--bg-hover)",
                                                        color: "var(--fg-dim)",
                                                        border: "none",
                                                        borderRadius: 4,
                                                        padding: "2px 8px",
                                                        fontSize: 11,
                                                        cursor: "pointer",
                                                        flexShrink: 0,
                                                    }, children: "\u53D6\u6D88" })] })) : (_jsxs("div", { children: [_jsxs("div", { style: {
                                                        fontSize: 13,
                                                        fontWeight: s.id === currentSessionId ? 600 : 400,
                                                        color: "var(--fg-bright)",
                                                        overflow: "hidden",
                                                        textOverflow: "ellipsis",
                                                        whiteSpace: "nowrap",
                                                        display: "flex",
                                                        alignItems: "center",
                                                        gap: 4,
                                                    }, children: [pinned.has(s.id) && (_jsx("span", { style: { flexShrink: 0, fontSize: 11 }, title: "\u5DF2\u7F6E\u9876", children: "\uD83D\uDCCC" })), s.title || "Untitled"] }), _jsxs("div", { style: { fontSize: 10, color: "var(--fg-dim)", marginTop: 2 }, children: [timeLabel(s.createdAt), s.compressionMode && (_jsx("span", { style: {
                                                                marginLeft: 8,
                                                                padding: "1px 6px",
                                                                borderRadius: 4,
                                                                background: s.compressionMode === "sync" ? "var(--bg-hover)" : "var(--bg-hover)",
                                                                color: s.compressionMode === "sync" ? "var(--fg-bright)" : "var(--fg-dim)",
                                                                fontSize: 9,
                                                                fontWeight: 500,
                                                            }, children: s.compressionMode === "sync" ? "同步" : "异步" }))] })] })) }), _jsxs("div", { style: { position: "relative", flexShrink: 0 }, children: [_jsx("button", { onClick: (e) => {
                                                    e.stopPropagation();
                                                    setMenuId(menuId === s.id ? null : s.id);
                                                }, style: {
                                                    background: "none",
                                                    border: "none",
                                                    color: "var(--fg-dim)",
                                                    cursor: "pointer",
                                                    fontSize: 15,
                                                    padding: "4px 6px",
                                                    borderRadius: 4,
                                                    lineHeight: 1,
                                                }, title: "\u64CD\u4F5C", children: "\u00B7\u00B7\u00B7" }), menuId === s.id && (_jsxs("div", { className: "session-dropdown-menu", style: {
                                                    position: "absolute",
                                                    right: 0,
                                                    top: "100%",
                                                    marginTop: 2,
                                                    background: "var(--bg-lighter)",
                                                    border: "1px solid var(--border)",
                                                    borderRadius: 4,
                                                    zIndex: 100,
                                                    boxShadow: "0 2px 12px rgba(0,0,0,0.3)",
                                                    overflow: "hidden",
                                                    minWidth: 90,
                                                }, children: [_jsx("button", { onClick: (e) => { e.stopPropagation(); handleSummarize(s.id); }, disabled: summarizing.has(s.id), style: {
                                                            display: "block",
                                                            width: "100%",
                                                            textAlign: "left",
                                                            background: "none",
                                                            border: "none",
                                                            borderBottom: "1px solid var(--border)",
                                                            color: "var(--fg)",
                                                            padding: "7px 12px",
                                                            fontSize: 12,
                                                            cursor: "pointer",
                                                            fontFamily: "inherit",
                                                        }, children: summarizing.has(s.id) ? "..." : "Summary" }), _jsx("button", { onClick: (e) => { e.stopPropagation(); handlePin(s.id); }, style: {
                                                            display: "block",
                                                            width: "100%",
                                                            textAlign: "left",
                                                            background: "none",
                                                            border: "none",
                                                            borderBottom: "1px solid var(--border)",
                                                            color: "var(--fg)",
                                                            padding: "7px 12px",
                                                            fontSize: 12,
                                                            cursor: "pointer",
                                                            fontFamily: "inherit",
                                                        }, children: pinned.has(s.id) ? "Unpin" : "Pin" }), _jsx("button", { onClick: (e) => { e.stopPropagation(); startRename(s); }, style: {
                                                            display: "block",
                                                            width: "100%",
                                                            textAlign: "left",
                                                            background: "none",
                                                            border: "none",
                                                            color: "var(--fg)",
                                                            padding: "7px 12px",
                                                            fontSize: 12,
                                                            cursor: "pointer",
                                                            fontFamily: "inherit",
                                                        }, children: "Rename" })] }))] }), _jsx("button", { style: {
                                            background: "none",
                                            border: "none",
                                            color: "var(--fg-dim)",
                                            cursor: "pointer",
                                            fontSize: 14,
                                            padding: "2px 6px",
                                            flexShrink: 0,
                                            visibility: s.id === currentSessionId && sessions.length <= 1 ? "hidden" : "visible",
                                        }, onClick: (e) => handleDelete(s.id, e), title: "Delete", children: "\u00D7" })] }) }, s.id))) })] })] }));
}
