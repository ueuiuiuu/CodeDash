import { jsx as _jsx, jsxs as _jsxs } from "react/jsx-runtime";
/**
 * 欢迎页 — 无项目时显示
 *
 * 功能：
 *  - 打开项目文件夹
 *  - 最近打开过的项目列表（点击重新打开 / 移除）
 *  - 打开设置
 */
import { useState, useCallback, useEffect } from "react";
import { getRecentProjects, removeRecentProject, } from "../store/projects";
import ProjectTypeBadge from "./ProjectTypeBadge";
export default function WelcomeScreen({ onOpenProject, onCreateProject, onOpenSettings, opening }) {
    const [recentProjects, setRecentProjects] = useState([]);
    const [windowMaximized, setWindowMaximized] = useState(false);
    useEffect(() => {
        setRecentProjects(getRecentProjects());
    }, []);
    useEffect(() => {
        window.udash.windowIsMaximized().then(setWindowMaximized);
        return window.udash.onWindowStateChange(setWindowMaximized);
    }, []);
    const handleOpenFolder = useCallback(async () => {
        const folderPath = await window.udash.openFolder();
        if (folderPath) {
            onOpenProject(folderPath);
        }
    }, [onOpenProject]);
    const handleClickRecent = useCallback((p) => {
        onOpenProject(p.path);
    }, [onOpenProject]);
    const handleRemoveRecent = useCallback((e, p) => {
        e.stopPropagation();
        removeRecentProject(p.path);
        setRecentProjects(getRecentProjects());
    }, []);
    return (_jsxs("div", { className: "welcome-screen", children: [_jsxs("div", { className: "welcome-titlebar", children: [_jsx("div", { className: "welcome-titlebar-drag" }), _jsxs("div", { className: "welcome-titlebar-actions", children: [_jsx("button", { className: "win-ctrl-btn", onClick: () => window.udash.windowMinimize(), title: "Minimize", children: _jsx("svg", { width: "11", height: "11", viewBox: "0 0 11 11", children: _jsx("rect", { x: "1", y: "5", width: "9", height: "1", fill: "currentColor" }) }) }), _jsx("button", { className: "win-ctrl-btn", onClick: () => window.udash.windowMaximize(), title: windowMaximized ? "Restore" : "Maximize", children: windowMaximized ? (_jsxs("svg", { width: "11", height: "11", viewBox: "0 0 11 11", children: [_jsx("rect", { x: "2.5", y: "0.5", width: "7", height: "7", fill: "none", stroke: "currentColor", strokeWidth: "1" }), _jsx("rect", { x: "0.5", y: "2.5", width: "7", height: "7", fill: "var(--bg)", stroke: "currentColor", strokeWidth: "1" })] })) : (_jsx("svg", { width: "11", height: "11", viewBox: "0 0 11 11", children: _jsx("rect", { x: "1", y: "1", width: "9", height: "9", fill: "none", stroke: "currentColor", strokeWidth: "1" }) })) }), _jsx("button", { className: "win-ctrl-btn win-close", onClick: () => window.udash.windowClose(), title: "Close", children: _jsxs("svg", { width: "11", height: "11", viewBox: "0 0 11 11", children: [_jsx("line", { x1: "1", y1: "1", x2: "10", y2: "10", stroke: "currentColor", strokeWidth: "1.2" }), _jsx("line", { x1: "10", y1: "1", x2: "1", y2: "10", stroke: "currentColor", strokeWidth: "1.2" })] }) })] })] }), _jsxs("div", { className: "welcome-card", children: [_jsx("div", { className: "welcome-logo", children: "CodeDash" }), _jsx("div", { className: "welcome-subtitle", children: "Agent-powered development environment" }), _jsxs("div", { className: "welcome-actions", children: [_jsx("button", { className: "welcome-btn primary", onClick: handleOpenFolder, disabled: opening, children: opening ? "Opening..." : "Open Project" }), _jsx("button", { className: "welcome-btn primary", onClick: onCreateProject, disabled: opening, style: { background: "var(--bg-lighter)", border: "1px solid var(--border)", color: "var(--fg)" }, children: "Create Project" }), _jsx("button", { className: "welcome-btn secondary", onClick: onOpenSettings, children: "Settings" })] }), recentProjects.length > 0 && (_jsxs("div", { className: "welcome-recent", children: [_jsx("div", { className: "welcome-recent-title", children: "Recent Projects" }), _jsx("div", { className: "welcome-recent-list", children: recentProjects.map((p) => (_jsxs("div", { className: "welcome-recent-item", onClick: () => handleClickRecent(p), title: p.path, children: [_jsx("span", { className: "welcome-recent-icon", children: "\uD83D\uDCC1" }), _jsx("span", { className: "welcome-recent-name", children: p.name }), _jsx(ProjectTypeBadge, { type: p.type }), _jsx("span", { className: "welcome-recent-path", children: p.path }), _jsx("button", { className: "welcome-recent-remove", onClick: (e) => handleRemoveRecent(e, p), title: "Remove from list", children: "\u00D7" })] }, p.path))) })] }))] })] }));
}
