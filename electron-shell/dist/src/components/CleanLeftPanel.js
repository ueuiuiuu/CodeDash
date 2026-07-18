import { jsx as _jsx, jsxs as _jsxs, Fragment as _Fragment } from "react/jsx-runtime";
import { useState, useEffect, useCallback, useRef, useMemo } from "react";
import { getRecentProjects, removeRecentProject, } from "../store/projects";
import { agent } from "../store/agent";
import ProjectTypeBadge from "./ProjectTypeBadge";
function timeLabel(ts) {
    const d = new Date(ts);
    const now = new Date();
    const diff = now.getTime() - d.getTime();
    if (diff < 60_000)
        return "刚刚";
    if (diff < 3_600_000)
        return `${Math.floor(diff / 60_000)}m前`;
    if (diff < 86_400_000)
        return `${Math.floor(diff / 3_600_000)}h前`;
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
export default function CleanLeftPanel({ workspaceRoot, currentSessionId, onSelectSession, onOpenProject, onNewChat, onSkills, onAutomation, onSettings, isActive, }) {
    const [projects, setProjects] = useState([]);
    const [sessions, setSessions] = useState([]);
    const [loading, setLoading] = useState(false);
    const [pinned, setPinned] = useState(new Set());
    // 行内编辑
    const [editingId, setEditingId] = useState(null);
    const [editValue, setEditValue] = useState("");
    const editInputRef = useRef(null);
    // 菜单
    const [menuId, setMenuId] = useState(null);
    const [summarizing, setSummarizing] = useState(new Set());
    // 有链任务的会话（自动化触发的待执行会话）
    const [chainPendingSet, setChainPendingSet] = useState(new Set());
    // 分割线拖拽
    const [dividerY, setDividerY] = useState(50); // 百分比, 上方项目区高度
    const dividerRef = useRef(null);
    const draggingRef = useRef(false);
    // 加载最近项目
    useEffect(() => {
        setProjects(getRecentProjects());
    }, [workspaceRoot]);
    // 加载会话列表
    const loadSessions = useCallback(async () => {
        try {
            const result = await agent.listSessions(workspaceRoot || undefined);
            const all = result.sessions ?? [];
            setSessions(all);
            // 检查哪些会话有未完成的链任务
            const pending = new Set();
            await Promise.all(all.map(async (s) => {
                try {
                    const cs = (await agent.request("chain/status", {
                        sessionId: s.id,
                    }));
                    const tasks = cs?.chain?.tasks ?? [];
                    if (tasks.some((t) => t.status === "pending" || t.status === "in_progress")) {
                        pending.add(s.id);
                    }
                }
                catch {
                    // ignore
                }
            }));
            setChainPendingSet(pending);
        }
        catch {
            // agent-core 未就绪
        }
    }, [workspaceRoot]);
    useEffect(() => {
        loadSessions();
    }, [loadSessions]);
    // 初始加载时自动选中第一个会话（解决默认空对话问题）
    useEffect(() => {
        if (sessions.length > 0 && currentSessionId && !sessions.find(s => s.id === currentSessionId)) {
            onSelectSession(sessions[0].id);
        }
    }, [sessions, currentSessionId, onSelectSession]);
    // 监听自动化任务执行通知，刷新会话列表
    const [autoError, setAutoError] = useState(null);
    useEffect(() => {
        const unsub = agent.onNotification("automation/task-due", (event) => {
            loadSessions();
            if (event?.type === "automation_started" && event?.sessionId) {
                onSelectSession(event.sessionId);
                onNewChat();
            }
            if (event?.type === "automation_failed") {
                setAutoError(`${event?.taskName ?? "任务"}: ${event?.error ?? "未知错误"}`);
            }
            if (event?.type === "automation_completed") {
                setAutoError(null);
            }
        });
        // 也监听 chain_done 确保链执行完后刷新状态
        const unsubChain = agent.onChainDone(() => {
            loadSessions();
        });
        return () => { unsub(); unsubChain(); };
    }, [loadSessions, onSelectSession, onNewChat]);
    // 排序：置顶优先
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
    const handleCreateSession = async () => {
        setLoading(true);
        try {
            const result = await agent.createSession(workspaceRoot, "async");
            if (result.sessionId) {
                const allSessions = await agent.listSessions(workspaceRoot || undefined);
                const untitledN = nextUntitledNumber(allSessions.sessions ?? []);
                agent.request("session/title", { sessionId: result.sessionId, title: `Untitled${untitledN}` }).catch(() => { });
                await loadSessions();
                onSelectSession(result.sessionId);
                onNewChat();
            }
        }
        catch (e) {
            console.error("create session failed", e);
        }
        finally {
            setLoading(false);
        }
    };
    const handleDeleteSession = async (sessionId, e) => {
        e.stopPropagation();
        setMenuId(null);
        try {
            await agent.deleteSession(sessionId);
            if (sessionId === currentSessionId && sessions.length > 1) {
                const remaining = sessions.filter((s) => s.id !== sessionId);
                onSelectSession(remaining[0].id);
            }
            await loadSessions();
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
            await loadSessions();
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
            await loadSessions();
        }
        catch {
            // ignore
        }
        setEditingId(null);
    };
    const cancelRename = () => {
        setEditingId(null);
    };
    // 分割线拖拽
    const handleDividerMouseDown = (e) => {
        e.preventDefault();
        draggingRef.current = true;
        const container = dividerRef.current?.parentElement;
        if (!container)
            return;
        const onMove = (ev) => {
            if (!draggingRef.current)
                return;
            const rect = container.getBoundingClientRect();
            const y = ev.clientY - rect.top;
            const pct = Math.max(20, Math.min(80, (y / rect.height) * 100));
            setDividerY(pct);
        };
        const onUp = () => {
            draggingRef.current = false;
            document.removeEventListener("mousemove", onMove);
            document.removeEventListener("mouseup", onUp);
        };
        document.addEventListener("mousemove", onMove);
        document.addEventListener("mouseup", onUp);
    };
    // ESC 关闭
    useEffect(() => {
        const onKey = (e) => {
            if (e.key === "Escape") {
                if (menuId)
                    setMenuId(null);
                else if (editingId)
                    cancelRename();
            }
        };
        window.addEventListener("keydown", onKey);
        return () => window.removeEventListener("keydown", onKey);
    }, [editingId, menuId]);
    // 点击外部关闭菜单
    useEffect(() => {
        if (!menuId)
            return;
        const handler = (e) => {
            const target = e.target;
            if (!target.closest(".clean-session-menu")) {
                setMenuId(null);
            }
        };
        document.addEventListener("mousedown", handler);
        return () => document.removeEventListener("mousedown", handler);
    }, [menuId]);
    const handleRemoveProject = (e, p) => {
        e.stopPropagation();
        removeRecentProject(p.path);
        setProjects(getRecentProjects());
    };
    const handleOpenProject = useCallback(async (e, p) => {
        e.stopPropagation();
        if (p.path === workspaceRoot)
            return; // 已经是当前项目
        try {
            await onOpenProject(p.path);
        }
        catch (err) {
            console.error("打开项目失败:", err);
        }
    }, [workspaceRoot, onOpenProject]);
    return (_jsxs("div", { className: "clean-left-panel", children: [autoError && (_jsxs("div", { style: {
                    margin: "4px 8px",
                    padding: "6px 10px",
                    borderRadius: 6,
                    background: "rgba(255, 80, 80, 0.12)",
                    border: "1px solid rgba(255, 80, 80, 0.3)",
                    color: "#ff6b6b",
                    fontSize: 11,
                    lineHeight: 1.4,
                    display: "flex",
                    alignItems: "flex-start",
                    gap: 6,
                }, children: [_jsx("span", { style: { flexShrink: 0 }, children: "\u26A0" }), _jsx("span", { style: { flex: 1, wordBreak: "break-all" }, children: autoError }), _jsx("button", { onClick: () => setAutoError(null), style: {
                            background: "none", border: "none", color: "#ff6b6b",
                            fontSize: 14, cursor: "pointer", padding: 0, lineHeight: 1,
                            flexShrink: 0,
                        }, children: "\u00D7" })] })), _jsxs("div", { className: "clean-left-nav", children: [_jsxs("button", { className: "clean-nav-btn", onClick: handleCreateSession, disabled: loading, children: [_jsx("span", { className: "clean-nav-icon", children: "+" }), _jsx("span", { children: loading ? "创建中..." : "新对话" })] }), _jsxs("button", { className: "clean-nav-btn", onClick: onSkills, children: [_jsx("span", { className: "clean-nav-icon", children: "\u26A1" }), _jsx("span", { children: "\u6280\u80FD" })] }), _jsxs("button", { className: "clean-nav-btn", onClick: onAutomation, children: [_jsx("span", { className: "clean-nav-icon", children: "\u23F1" }), _jsx("span", { children: "\u81EA\u52A8\u5316" })] }), _jsxs("button", { className: "clean-nav-btn", onClick: () => { }, children: [_jsx("span", { className: "clean-nav-icon", children: "\uD83D\uDCC1" }), _jsx("span", { children: "\u9879\u76EE" })] })] }), _jsxs("div", { className: "clean-left-projects", style: { height: `${dividerY}%`, minHeight: 0 }, children: [_jsx("div", { className: "clean-section-label", children: "\u9879\u76EE" }), _jsx("div", { className: "clean-project-list", children: projects.length === 0 ? (_jsx("div", { className: "clean-empty-hint", children: "\u6682\u65E0\u6700\u8FD1\u9879\u76EE" })) : (projects.map((p) => (_jsxs("div", { className: `clean-project-item${p.path === workspaceRoot ? " active" : ""}`, onClick: (e) => handleOpenProject(e, p), title: p.path, children: [_jsx("span", { className: "clean-project-icon", children: "\uD83D\uDCC1" }), _jsxs("div", { className: "clean-project-info", children: [_jsxs("div", { className: "clean-project-name", children: [p.name, _jsx(ProjectTypeBadge, { type: p.type })] }), _jsx("div", { className: "clean-project-path", children: p.path })] }), _jsx("button", { className: "clean-project-remove", onClick: (e) => handleRemoveProject(e, p), title: "\u4ECE\u5217\u8868\u4E2D\u79FB\u9664", children: "\u00D7" })] }, p.path)))) })] }), _jsx("div", { ref: dividerRef, className: "clean-divider", onMouseDown: handleDividerMouseDown, children: _jsx("div", { className: "clean-divider-line" }) }), _jsxs("div", { className: "clean-left-sessions", style: { height: `${100 - dividerY}%`, minHeight: 0 }, children: [_jsx("div", { className: "clean-section-label", children: "\u4F1A\u8BDD" }), _jsx("div", { className: "clean-session-list", children: sortedSessions.length === 0 ? (_jsx("div", { className: "clean-empty-hint", children: "\u6682\u65E0\u4F1A\u8BDD" })) : (sortedSessions.map((s) => (_jsxs("div", { className: `clean-session-item${s.id === currentSessionId ? " active" : ""}`, onClick: () => {
                                if (s.id !== currentSessionId)
                                    onSelectSession(s.id);
                            }, children: [_jsx("span", { className: `clean-session-dot${chainPendingSet.has(s.id) ? " chain-pending" : ""}`, style: {
                                        background: chainPendingSet.has(s.id)
                                            ? "#4080ff"
                                            : s.id === currentSessionId
                                                ? "var(--accent)"
                                                : "var(--fg-dim)",
                                    } }), _jsx("div", { className: "clean-session-info", children: editingId === s.id ? (_jsxs("div", { className: "clean-session-edit-row", children: [_jsx("input", { ref: editInputRef, value: editValue, onChange: (e) => setEditValue(e.target.value), onKeyDown: (e) => {
                                                    if (e.key === "Enter")
                                                        confirmRename();
                                                    if (e.key === "Escape") {
                                                        cancelRename();
                                                        e.stopPropagation();
                                                    }
                                                }, onClick: (e) => e.stopPropagation(), className: "clean-session-edit-input" }), _jsx("button", { onClick: (e) => { e.stopPropagation(); confirmRename(); }, className: "clean-session-edit-confirm", children: "\u786E\u8BA4" }), _jsx("button", { onClick: (e) => { e.stopPropagation(); cancelRename(); }, className: "clean-session-edit-cancel", children: "\u53D6\u6D88" })] })) : (_jsxs(_Fragment, { children: [_jsxs("div", { className: "clean-session-title", children: [pinned.has(s.id) && (_jsx("span", { className: "clean-session-pin", title: "\u5DF2\u7F6E\u9876", children: "\uD83D\uDCCC" })), s.title || "Untitled"] }), _jsxs("div", { className: "clean-session-meta", children: [timeLabel(s.createdAt), s.compressionMode && (_jsx("span", { className: "clean-session-mode", children: s.compressionMode === "sync" ? "同步" : "异步" }))] })] })) }), _jsxs("div", { style: { position: "relative", flexShrink: 0 }, children: [_jsx("button", { onClick: (e) => {
                                                e.stopPropagation();
                                                setMenuId(menuId === s.id ? null : s.id);
                                            }, className: "clean-session-menu-btn", title: "\u64CD\u4F5C", children: "\u00B7\u00B7\u00B7" }), menuId === s.id && (_jsxs("div", { className: "clean-session-menu", children: [_jsx("button", { onClick: (e) => { e.stopPropagation(); handleSummarize(s.id); }, disabled: summarizing.has(s.id), className: "clean-session-menu-item", children: summarizing.has(s.id) ? "..." : "AI 摘要" }), _jsx("button", { onClick: (e) => { e.stopPropagation(); handlePin(s.id); }, className: "clean-session-menu-item", children: pinned.has(s.id) ? "取消置顶" : "置顶" }), _jsx("button", { onClick: (e) => { e.stopPropagation(); startRename(s); }, className: "clean-session-menu-item", children: "\u91CD\u547D\u540D" })] }))] }), _jsx("button", { className: "clean-session-delete", onClick: (e) => handleDeleteSession(s.id, e), title: "\u5220\u9664", style: {
                                        visibility: s.id === currentSessionId && sessions.length <= 1 ? "hidden" : "visible",
                                    }, children: "\u00D7" })] }, s.id)))) })] }), _jsx("div", { className: "clean-left-footer", children: _jsxs("button", { className: "clean-nav-btn", onClick: onSettings, children: [_jsx("span", { className: "clean-nav-icon", children: "\u2699" }), _jsx("span", { children: "\u8BBE\u7F6E" })] }) })] }));
}
