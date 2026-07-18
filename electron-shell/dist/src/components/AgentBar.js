import { jsx as _jsx, jsxs as _jsxs } from "react/jsx-runtime";
import { useState, useEffect, useCallback } from "react";
import { agent } from "../store/agent";
export default function AgentBar({ onClose, currentSessionId, onSelectSession, workspaceRoot }) {
    const [sessions, setSessions] = useState([]);
    const [loading, setLoading] = useState(false);
    const loadSessions = useCallback(async () => {
        try {
            const result = await agent.listSessions();
            setSessions(result.sessions ?? []);
        }
        catch {
            // agent-core 未就绪时不更新
        }
    }, []);
    useEffect(() => {
        loadSessions();
    }, [loadSessions]);
    const handleCreate = async () => {
        setLoading(true);
        try {
            const result = await agent.createSession(workspaceRoot);
            if (result.sessionId) {
                await loadSessions();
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
        try {
            await agent.deleteSession(sessionId);
            // 如果删除的是当前会话，切换到第一个可用会话
            if (sessionId === currentSessionId) {
                const remaining = sessions.filter((s) => s.id !== sessionId);
                if (remaining.length > 0) {
                    onSelectSession(remaining[0].id);
                }
            }
            await loadSessions();
        }
        catch (e) {
            console.error("delete session failed", e);
        }
    };
    const handleSelect = (sessionId) => {
        if (sessionId !== currentSessionId) {
            onSelectSession(sessionId);
        }
    };
    // 按 workspaceRoot 分组
    const groups = new Map();
    for (const s of sessions) {
        const key = s.workspaceRoot || "(no project)";
        if (!groups.has(key))
            groups.set(key, []);
        groups.get(key).push(s);
    }
    // 当前项目排前面
    const sortedGroups = [...groups.entries()].sort(([a], [b]) => {
        if (a === workspaceRoot)
            return -1;
        if (b === workspaceRoot)
            return 1;
        return a.localeCompare(b);
    });
    return (_jsxs("div", { className: "agent-bar", children: [_jsxs("div", { className: "panel-header", style: { justifyContent: "space-between" }, children: [_jsx("span", { children: "Sessions" }), _jsx("button", { onClick: onClose, style: {
                            background: "none",
                            border: "none",
                            color: "var(--fg-dim)",
                            cursor: "pointer",
                            fontSize: 14,
                        }, children: "\u00D7" })] }), _jsx("div", { style: { padding: "4px 8px" }, children: _jsx("button", { className: "tb-btn", onClick: handleCreate, disabled: loading, style: { width: "100%", fontSize: 12 }, children: loading ? "Creating..." : "+ New Session" }) }), sessions.length === 0 && (_jsx("div", { style: { padding: "8px", color: "var(--fg-dim)", fontSize: 12, textAlign: "center" }, children: "No sessions" })), sortedGroups.map(([project, items]) => (_jsxs("div", { children: [_jsx("div", { style: {
                            padding: "4px 8px",
                            fontSize: 10,
                            color: "var(--fg-dim)",
                            borderBottom: "1px solid var(--border)",
                        }, children: project === "(no project)" ? project : project.split(/[/\\]/).pop() }), items.map((s) => (_jsxs("div", { className: `agent-bar-item ${s.id === currentSessionId ? "active" : ""}`, onClick: () => handleSelect(s.id), style: { cursor: "pointer", display: "flex", justifyContent: "space-between", alignItems: "center" }, children: [_jsxs("div", { style: { flex: 1, minWidth: 0 }, children: [_jsx("div", { children: s.id === currentSessionId ? "Current" : s.id.slice(0, 8) }), _jsx("div", { style: { color: "var(--fg-dim)", fontSize: 10 }, children: new Date(s.createdAt).toLocaleDateString() })] }), _jsx("button", { onClick: (e) => handleDelete(s.id, e), style: {
                                    background: "none",
                                    border: "none",
                                    color: "var(--fg-dim)",
                                    cursor: "pointer",
                                    fontSize: 12,
                                    padding: "2px 4px",
                                    borderRadius: 3,
                                    visibility: s.id === currentSessionId && sessions.length === 1 ? "hidden" : "visible",
                                }, title: "Delete session", children: "\u2715" })] }, s.id)))] }, project)))] }));
}
