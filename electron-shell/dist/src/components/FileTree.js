import { jsx as _jsx, jsxs as _jsxs, Fragment as _Fragment } from "react/jsx-runtime";
import { useState, useCallback, useEffect, useRef } from "react";
import { getRecentProjects } from "../store/projects";
import ProjectTypeBadge from "./ProjectTypeBadge";
export default function FileTree({ root, tree, onSelect, onRefresh, onProjectSwitch }) {
    const [contextMenu, setContextMenu] = useState(null);
    const [clipboard, setClipboard] = useState(null);
    const [renaming, setRenaming] = useState(null);
    const [creating, setCreating] = useState(null);
    const [projectMenuOpen, setProjectMenuOpen] = useState(false);
    const projectBtnRef = useRef(null);
    // 点击外部关闭项目下拉（使用 click 而非 mousedown，避免关闭先于项目项 onClick 执行）
    useEffect(() => {
        if (!projectMenuOpen)
            return;
        const handler = (e) => {
            if (projectBtnRef.current && !projectBtnRef.current.contains(e.target)) {
                setProjectMenuOpen(false);
            }
        };
        document.addEventListener("click", handler);
        return () => document.removeEventListener("click", handler);
    }, [projectMenuOpen]);
    const recentProjects = getRecentProjects().filter((p) => p.path !== root);
    // 点击外部关闭菜单
    useEffect(() => {
        if (!contextMenu)
            return;
        const handler = () => setContextMenu(null);
        document.addEventListener("mousedown", handler);
        return () => document.removeEventListener("mousedown", handler);
    }, [contextMenu]);
    // 刷新并关闭菜单
    const refreshAndClose = useCallback(async () => {
        setContextMenu(null);
        setRenaming(null);
        setCreating(null);
        await onRefresh();
    }, [onRefresh]);
    // 右键菜单
    const handleContextMenu = useCallback((e, node) => {
        e.preventDefault();
        e.stopPropagation();
        setContextMenu({ x: e.clientX, y: e.clientY, node });
    }, []);
    // 新建文件
    const handleNewFile = useCallback((parentPath) => {
        const p = parentPath.endsWith("/") ? parentPath : parentPath + "/";
        setCreating({ parentPath: p, type: "file", value: "" });
        setContextMenu(null);
    }, []);
    // 新建文件夹
    const handleNewFolder = useCallback((parentPath) => {
        const p = parentPath.endsWith("/") ? parentPath : parentPath + "/";
        setCreating({ parentPath: p, type: "dir", value: "" });
        setContextMenu(null);
    }, []);
    const confirmCreate = useCallback(async () => {
        if (!creating || !creating.value.trim()) {
            setCreating(null);
            return;
        }
        const fullPath = creating.parentPath + creating.value.trim();
        try {
            if (creating.type === "file") {
                await window.udash.fileCreate(fullPath);
            }
            else {
                await window.udash.dirCreate(fullPath);
            }
        }
        catch { /* ignore */ }
        await refreshAndClose();
    }, [creating, refreshAndClose]);
    // 删除
    const handleDelete = useCallback(async (targetPath) => {
        try {
            await window.udash.fileDelete(targetPath);
        }
        catch { /* ignore */ }
        await refreshAndClose();
    }, [refreshAndClose]);
    // 重命名
    const startRename = useCallback((nodePath) => {
        const name = nodePath.split("/").pop() || "";
        setRenaming({ path: nodePath, value: name });
        setContextMenu(null);
    }, []);
    const confirmRename = useCallback(async () => {
        if (!renaming || !renaming.value.trim()) {
            setRenaming(null);
            return;
        }
        const parts = renaming.path.split("/");
        parts.pop();
        const newPath = parts.join("/") + "/" + renaming.value.trim();
        try {
            await window.udash.fileRename(renaming.path, newPath);
        }
        catch { /* ignore */ }
        await refreshAndClose();
    }, [renaming, refreshAndClose]);
    // 复制
    const handleCopy = useCallback((node) => {
        setClipboard({ path: node.path, isDir: node.isDir, isCut: false });
        setContextMenu(null);
    }, []);
    // 剪切
    const handleCut = useCallback((node) => {
        setClipboard({ path: node.path, isDir: node.isDir, isCut: true });
        setContextMenu(null);
    }, []);
    // 粘贴
    const handlePaste = useCallback(async (targetDirPath) => {
        if (!clipboard)
            return;
        const name = clipboard.path.split("/").pop() || "";
        const dest = targetDirPath.endsWith("/") ? targetDirPath + name : targetDirPath + "/" + name;
        try {
            if (clipboard.isCut) {
                await window.udash.fileRename(clipboard.path, dest);
                setClipboard(null);
            }
            else {
                // 复制：创建 + 读取写入内容
                if (clipboard.isDir) {
                    await window.udash.dirCreate(dest);
                }
                else {
                    await window.udash.fileCreate(dest);
                    const result = await window.udash.fileRead(clipboard.path);
                    if (result.content !== undefined) {
                        await window.udash.fileWrite(dest, result.content);
                    }
                }
            }
        }
        catch { /* ignore */ }
        await refreshAndClose();
    }, [clipboard, refreshAndClose]);
    // 复制路径
    const copyPath = useCallback((nodePath) => {
        navigator.clipboard.writeText(nodePath).catch(() => { });
        setContextMenu(null);
    }, []);
    // 复制相对路径
    const copyRelativePath = useCallback((nodePath) => {
        const rel = root ? nodePath.replace(root.replace(/\\/g, "/"), "").replace(/^\//, "") : nodePath;
        navigator.clipboard.writeText(rel).catch(() => { });
        setContextMenu(null);
    }, [root]);
    // 终端打开
    const openInTerminal = useCallback((nodePath) => {
        const dir = contextMenu?.node.isDir ? nodePath : nodePath.substring(0, nodePath.lastIndexOf("/"));
        window.udash.openTerminal(dir || nodePath).catch(() => { });
        setContextMenu(null);
    }, [contextMenu]);
    // 资源管理器打开
    const openInExplorer = useCallback(async (nodePath) => {
        await window.udash.openExplorer(nodePath);
        setContextMenu(null);
    }, []);
    // 构建菜单项
    const buildMenuItems = () => {
        if (!contextMenu)
            return [];
        const { node } = contextMenu;
        const items = [];
        if (node.isDir) {
            items.push({ label: "新建文件", onClick: () => handleNewFile(node.path) });
            items.push({ label: "新建文件夹", onClick: () => handleNewFolder(node.path) });
        }
        items.push({ label: "复制", onClick: () => handleCopy(node) });
        items.push({ label: "剪切", onClick: () => handleCut(node) });
        if (node.isDir && clipboard) {
            items.push({ label: "粘贴", onClick: () => handlePaste(node.path) });
        }
        items.push({ label: "复制路径", onClick: () => copyPath(node.path) });
        items.push({ label: "复制相对路径", onClick: () => copyRelativePath(node.path) });
        items.push({ label: "重命名", onClick: () => startRename(node.path) });
        items.push({ label: "删除", onClick: () => handleDelete(node.path) });
        const dirPath = node.isDir ? node.path : node.path.substring(0, node.path.lastIndexOf("/"));
        items.push({ label: "终端中打开", onClick: () => window.udash.openTerminal(dirPath).catch(() => { }) });
        items.push({ label: "资源管理器中打开", onClick: () => openInExplorer(node.path) });
        return items;
    };
    const menuItems = buildMenuItems();
    const menuStyle = {
        position: "fixed",
        left: contextMenu?.x ?? 0,
        top: contextMenu?.y ?? 0,
        background: "var(--bg-lighter)",
        border: "1px solid var(--border)",
        borderRadius: 4,
        zIndex: 1000,
        boxShadow: "0 4px 16px rgba(0,0,0,0.4)",
        overflow: "hidden",
        minWidth: 160,
        fontFamily: "inherit",
    };
    return (_jsxs("div", { className: "panel", style: { position: "relative" }, children: [_jsxs("div", { className: "panel-header", children: [_jsx("span", { children: "Explorer" }), onProjectSwitch && (_jsxs("div", { style: { marginLeft: "auto", position: "relative" }, children: [_jsx("button", { ref: projectBtnRef, className: "filetree-project-btn", onClick: (e) => { e.stopPropagation(); setProjectMenuOpen(!projectMenuOpen); }, children: "Project \u25BE" }), projectMenuOpen && (_jsxs("div", { className: "filetree-project-menu", children: [recentProjects.length === 0 ? (_jsx("div", { className: "filetree-project-empty", children: "\u65E0\u6700\u8FD1\u9879\u76EE" })) : (recentProjects.map((p) => (_jsxs("button", { className: "filetree-project-item", onClick: () => {
                                            setProjectMenuOpen(false);
                                            onProjectSwitch(p.path);
                                        }, title: p.path, children: [_jsx("span", { className: "filetree-project-name", children: p.name }), _jsx(ProjectTypeBadge, { type: p.type }), _jsx("span", { className: "filetree-project-path", children: p.path })] }, p.path)))), _jsx("div", { className: "filetree-project-sep" }), _jsx("button", { className: "filetree-project-item", onClick: async () => {
                                            setProjectMenuOpen(false);
                                            const folderPath = await window.udash.openFolder();
                                            if (folderPath)
                                                onProjectSwitch(folderPath);
                                        }, children: _jsx("span", { className: "filetree-project-name", children: "\uD83D\uDCC2 Open Project..." }) })] }))] }))] }), _jsx("div", { style: { padding: "4px 0" }, children: tree.length === 0 ? (_jsx("div", { className: "file-tree-item", style: { color: "var(--fg-dim)", fontStyle: "italic" }, children: "\u672A\u6253\u5F00\u5DE5\u4F5C\u533A" })) : (tree.map((node) => (_jsx(TreeNode, { node: node, depth: 0, onSelect: onSelect, onContextMenu: handleContextMenu, renaming: renaming, onRenameChange: (v) => setRenaming((p) => p ? { ...p, value: v } : null), onRenameConfirm: confirmRename, onRenameCancel: () => setRenaming(null), creating: creating, onCreateChange: (v) => setCreating((p) => p ? { ...p, value: v } : null), onCreateConfirm: confirmCreate, onCreateCancel: () => setCreating(null) }, node.path)))) }), contextMenu && (_jsxs("div", { style: menuStyle, onMouseDown: (e) => e.stopPropagation(), children: [menuItems.map((item, i) => (_jsx("button", { onClick: (e) => { e.stopPropagation(); item.onClick(); }, style: {
                            display: "block",
                            width: "100%",
                            textAlign: "left",
                            background: "none",
                            border: "none",
                            borderBottom: "1px solid var(--border)",
                            color: item.disabled ? "var(--fg-dim)" : "var(--fg)",
                            padding: "6px 12px",
                            fontSize: 12,
                            cursor: item.disabled ? "default" : "pointer",
                            fontFamily: "inherit",
                        }, children: item.label }, i))), clipboard && (_jsxs("div", { style: {
                            padding: "4px 12px",
                            fontSize: 10,
                            color: "var(--fg-dim)",
                            borderTop: "1px solid var(--border)",
                            background: "var(--bg)",
                        }, children: [clipboard.isCut ? "已剪切: " : "已复制: ", clipboard.path.split("/").pop()] }))] }))] }));
}
function TreeNode({ node, depth, onSelect, onContextMenu, renaming, onRenameChange, onRenameConfirm, onRenameCancel, creating, onCreateChange, onCreateConfirm, onCreateCancel, }) {
    const [expanded, setExpanded] = useState(depth < 2);
    // 显示创建输入框（仅文件夹节点下）
    if (creating && node.isDir && creating.parentPath === node.path + "/") {
        return (_jsxs(_Fragment, { children: [_jsxs("div", { className: "file-tree-item dir", style: { paddingLeft: 8 + depth * 14 }, onClick: () => setExpanded(!expanded), children: [expanded ? "▼ " : "▶ ", node.name] }), _jsxs("div", { style: { paddingLeft: 8 + (depth + 1) * 14, display: "flex", alignItems: "center", gap: 4, paddingRight: 8 }, children: [_jsx("input", { autoFocus: true, value: creating.value, onChange: (e) => onCreateChange(e.target.value), onKeyDown: (e) => {
                                if (e.key === "Enter")
                                    onCreateConfirm();
                                if (e.key === "Escape") {
                                    onCreateCancel();
                                    e.stopPropagation();
                                }
                            }, placeholder: creating.type === "file" ? "新文件" : "新文件夹", style: {
                                flex: 1,
                                background: "var(--bg)",
                                color: "var(--fg-bright)",
                                border: "1px solid var(--accent)",
                                borderRadius: 3,
                                padding: "2px 6px",
                                fontSize: 12,
                                minWidth: 0,
                            } }), _jsx("span", { style: { fontSize: 10 }, children: creating.type === "file" ? "📄" : "📁" })] }), expanded &&
                    node.children?.map((child) => (_jsx(TreeNode, { node: child, depth: depth + 1, onSelect: onSelect, onContextMenu: onContextMenu, renaming: renaming, onRenameChange: onRenameChange, onRenameConfirm: onRenameConfirm, onRenameCancel: onRenameCancel, creating: creating, onCreateChange: onCreateChange, onCreateConfirm: onCreateConfirm, onCreateCancel: onCreateCancel }, child.path)))] }));
    }
    if (node.isDir) {
        return (_jsxs(_Fragment, { children: [_jsxs("div", { className: "file-tree-item dir", style: { paddingLeft: 8 + depth * 14 }, onClick: () => setExpanded(!expanded), onContextMenu: (e) => onContextMenu(e, node), children: [expanded ? "▼ " : "▶ ", node.name] }), expanded &&
                    node.children?.map((child) => (_jsx(TreeNode, { node: child, depth: depth + 1, onSelect: onSelect, onContextMenu: onContextMenu, renaming: renaming, onRenameChange: onRenameChange, onRenameConfirm: onRenameConfirm, onRenameCancel: onRenameCancel, creating: creating, onCreateChange: onCreateChange, onCreateConfirm: onCreateConfirm, onCreateCancel: onCreateCancel }, child.path)))] }));
    }
    // 重命名中
    if (renaming && renaming.path === node.path) {
        return (_jsx("div", { style: { paddingLeft: 8 + depth * 14, display: "flex", alignItems: "center", gap: 4, paddingRight: 8 }, children: _jsx("input", { autoFocus: true, value: renaming.value, onChange: (e) => onRenameChange(e.target.value), onKeyDown: (e) => {
                    if (e.key === "Enter")
                        onRenameConfirm();
                    if (e.key === "Escape") {
                        onRenameCancel();
                        e.stopPropagation();
                    }
                }, onBlur: onRenameConfirm, style: {
                    flex: 1,
                    background: "var(--bg)",
                    color: "var(--fg-bright)",
                    border: "1px solid var(--accent)",
                    borderRadius: 3,
                    padding: "2px 6px",
                    fontSize: 12,
                    minWidth: 0,
                } }) }));
    }
    return (_jsx("div", { className: "file-tree-item file", style: { paddingLeft: 8 + depth * 14 }, onClick: () => onSelect(node.path), onContextMenu: (e) => onContextMenu(e, node), children: node.name }));
}
