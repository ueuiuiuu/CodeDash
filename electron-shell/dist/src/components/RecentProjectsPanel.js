import { jsx as _jsx, jsxs as _jsxs, Fragment as _Fragment } from "react/jsx-runtime";
import { useState, useEffect, useCallback } from "react";
import { getRecentProjects, removeRecentProject, } from "../store/projects";
import { agent } from "../store/agent";
import ProjectTypeBadge from "./ProjectTypeBadge";
function fmtTime(iso) {
    if (!iso)
        return "从未索引";
    const d = new Date(iso);
    const pad = (n) => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
export default function RecentProjectsPanel({ onOpenProject, onClose }) {
    const [projects, setProjects] = useState([]);
    const [indexMap, setIndexMap] = useState({});
    const [currentWorkspace, setCurrentWorkspace] = useState("");
    useEffect(() => {
        setProjects(getRecentProjects());
        setCurrentWorkspace(agent.getWorkspace());
    }, []);
    // 查询所有项目的索引状态
    useEffect(() => {
        const fetchAll = async () => {
            const map = {};
            for (const p of getRecentProjects()) {
                try {
                    map[p.path] = await agent.codeIndexStatus(p.path);
                }
                catch {
                    map[p.path] = { exists: false, models: [], lastIndexed: null, chunkCount: 0, indexing: false, error: "查询失败" };
                }
            }
            setIndexMap(map);
        };
        fetchAll();
    }, []);
    const handleRemove = useCallback((e, p) => {
        e.stopPropagation();
        removeRecentProject(p.path);
        setProjects(getRecentProjects());
        setIndexMap((prev) => {
            const next = { ...prev };
            delete next[p.path];
            return next;
        });
    }, []);
    const handleRebuild = useCallback(async (e, p) => {
        e.stopPropagation();
        // 如果不是当前项目，先打开
        if (p.path !== currentWorkspace) {
            await onOpenProject(p.path);
            // 等待一帧后再触发重建
            setTimeout(() => agent.rebuildCodeIndex(), 500);
        }
        else {
            await agent.rebuildCodeIndex();
        }
        // 更新状态
        setIndexMap((prev) => ({
            ...prev,
            [p.path]: { ...prev[p.path], indexing: true },
        }));
    }, [currentWorkspace, onOpenProject]);
    const handleUpdate = useCallback(async (e, p) => {
        e.stopPropagation();
        if (p.path !== currentWorkspace) {
            await onOpenProject(p.path);
            setTimeout(() => agent.updateCodeIndex(), 500);
        }
        else {
            await agent.updateCodeIndex();
        }
        setIndexMap((prev) => ({
            ...prev,
            [p.path]: { ...prev[p.path], indexing: true },
        }));
    }, [currentWorkspace, onOpenProject]);
    const handleDeleteIndex = useCallback(async (e, p) => {
        e.stopPropagation();
        await agent.deleteCodeIndex(p.path);
        // 更新索引状态
        setIndexMap((prev) => ({
            ...prev,
            [p.path]: { exists: false, models: [], lastIndexed: null, chunkCount: 0, indexing: false },
        }));
    }, []);
    return (_jsxs("div", { style: {
            height: "100%",
            display: "flex",
            flexDirection: "column",
            background: "var(--bg)",
        }, children: [_jsxs("div", { style: {
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    padding: "12px 20px",
                    borderBottom: "1px solid var(--border)",
                    flexShrink: 0,
                }, children: [_jsx("h2", { style: { fontSize: 16, fontWeight: 600, color: "var(--fg-bright)", margin: 0 }, children: "\u6700\u8FD1\u7684\u9879\u76EE" }), _jsx("button", { className: "tb-btn", onClick: onClose, children: "Close" })] }), _jsx("div", { style: { flex: 1, overflowY: "auto", padding: "16px 20px" }, children: projects.length === 0 ? (_jsx("div", { style: {
                        textAlign: "center",
                        color: "var(--fg-dim)",
                        fontSize: 12,
                        padding: 40,
                    }, children: "\u6682\u65E0\u6700\u8FD1\u9879\u76EE" })) : (_jsx("div", { style: { display: "flex", flexDirection: "column", gap: 6 }, children: projects.map((p) => {
                        const info = indexMap[p.path];
                        return (_jsxs("div", { title: p.path, style: {
                                padding: "10px 12px",
                                borderRadius: 6,
                                background: "var(--bg-light)",
                                border: "1px solid var(--border)",
                            }, children: [_jsxs("div", { onClick: () => onOpenProject(p.path), style: {
                                        display: "flex",
                                        alignItems: "center",
                                        gap: 10,
                                        cursor: "pointer",
                                    }, onMouseEnter: (e) => {
                                        e.currentTarget.parentElement.style.background = "var(--bg-hover)";
                                    }, onMouseLeave: (e) => {
                                        e.currentTarget.parentElement.style.background = "var(--bg-light)";
                                    }, children: [_jsx("span", { style: { fontSize: 18, flexShrink: 0 }, children: "\uD83D\uDCC1" }), _jsxs("div", { style: { flex: 1, minWidth: 0 }, children: [_jsxs("div", { style: { fontSize: 13, fontWeight: 500, color: "var(--fg-bright)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }, children: [p.name, _jsx(ProjectTypeBadge, { type: p.type })] }), _jsx("div", { style: { fontSize: 10, color: "var(--fg-dim)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", marginTop: 2 }, children: p.path })] }), _jsx("button", { onClick: (e) => handleRemove(e, p), title: "\u4ECE\u5217\u8868\u4E2D\u79FB\u9664", style: {
                                                background: "none",
                                                border: "none",
                                                color: "var(--fg-dim)",
                                                fontSize: 14,
                                                cursor: "pointer",
                                                padding: "2px 6px",
                                                borderRadius: 3,
                                                flexShrink: 0,
                                                opacity: 0,
                                                transition: "opacity 0.1s",
                                            }, onMouseEnter: (e) => { e.currentTarget.style.opacity = "1"; }, onMouseLeave: (e) => { e.currentTarget.style.opacity = "0"; }, children: "\u00D7" })] }), _jsx("div", { style: {
                                        marginTop: 8,
                                        paddingTop: 8,
                                        borderTop: "1px solid var(--border)",
                                        display: "flex",
                                        alignItems: "center",
                                        gap: 8,
                                        flexWrap: "wrap",
                                    }, children: info ? (_jsxs(_Fragment, { children: [info.error ? (_jsx("span", { style: { fontSize: 10, color: "var(--fg-dim)" }, children: info.error })) : info.indexing ? (_jsxs("span", { style: { fontSize: 10, color: "var(--accent)" }, children: [_jsx("span", { className: "dot-pulse", style: { display: "inline-block", verticalAlign: "middle", marginRight: 4 } }), "\u7D22\u5F15\u6784\u5EFA\u4E2D..."] })) : info.exists ? (_jsxs("span", { style: { fontSize: 10, color: "var(--fg-dim)" }, children: ["\u5DF2\u7D22\u5F15", info.models.length > 0 ? ` (${info.models.join(", ")})` : "", " | ", info.chunkCount, " \u4E2A\u7247\u6BB5 | ", fmtTime(info.lastIndexed)] })) : (_jsx("span", { style: { fontSize: 10, color: "var(--fg-dim)" }, children: "\u672A\u5EFA\u7D22\u5F15" })), _jsxs("div", { style: { display: "flex", gap: 4, marginLeft: "auto" }, children: [_jsx("button", { className: "tb-btn", style: { fontSize: 10, padding: "2px 8px" }, onClick: (e) => handleUpdate(e, p), disabled: info.indexing, children: "\u66F4\u65B0\u7D22\u5F15" }), _jsx("button", { className: "tb-btn", style: { fontSize: 10, padding: "2px 8px" }, onClick: (e) => handleRebuild(e, p), disabled: info.indexing, children: "\u91CD\u5EFA\u7D22\u5F15" }), _jsx("button", { className: "tb-btn", style: { fontSize: 10, padding: "2px 8px", color: "var(--danger, #e74c3c)" }, onClick: (e) => handleDeleteIndex(e, p), disabled: info.indexing, children: "\u5220\u9664\u7D22\u5F15" })] })] })) : (_jsx("span", { style: { fontSize: 10, color: "var(--fg-dim)" }, children: "\u67E5\u8BE2\u4E2D..." })) })] }, p.path));
                    }) })) })] }));
}
