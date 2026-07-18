import { jsx as _jsx, Fragment as _Fragment, jsxs as _jsxs } from "react/jsx-runtime";
import { useState, useCallback, useEffect } from "react";
import { Panel, PanelGroup, PanelResizeHandle } from "react-resizable-panels";
import FileTree from "./components/FileTree";
import EditorPanel from "./components/EditorPanel";
import ChatPanel from "./components/ChatPanel";
import { ErrorBoundary } from "./components/ErrorBoundary";
import DiffPanel from "./components/DiffPanel";
import SessionPanel from "./components/SessionPanel";
import SettingsPanel from "./components/SettingsPanel";
import RecentProjectsPanel from "./components/RecentProjectsPanel";
import WelcomeScreen from "./components/WelcomeScreen";
import ProjectTypeBadge from "./components/ProjectTypeBadge";
import { agent } from "./store/agent";
import { editorStore } from "./store/editor";
import { getLastProject, setLastProject, addRecentProject, clearLastProject, } from "./store/projects";
import CreateProjectDialog from "./components/CreateProjectDialog";
import CleanLayout from "./components/CleanLayout";
const STORAGE_KEY = "udash_settings";
export default function App() {
    const [editor, setEditor] = useState(editorStore.state);
    const [sessionPanelOpen, setSessionPanelOpen] = useState(false);
    const [settingsOpen, setSettingsOpen] = useState(false);
    const [diffPanel, setDiffPanel] = useState(null);
    const [agentStatus, setAgentStatus] = useState("connecting");
    const [workspaceRoot, setWorkspaceRoot] = useState("");
    const [currentSessionId, setCurrentSessionId] = useState("default");
    const [isActive, setIsActive] = useState(false);
    const [initializing, setInitializing] = useState(true); // 启动时检查上次项目
    const [openingProject, setOpeningProject] = useState(false); // 正在打开项目
    const [pendingChatInput, setPendingChatInput] = useState(null); // 编辑器选区→聊天（显示用）
    const [pendingFullMessage, setPendingFullMessage] = useState(null); // 实际发送给Agent的内容
    const [pendingAutoSend, setPendingAutoSend] = useState(null); // 编辑器Edit→Agent自动发送
    const [fileMenuOpen, setFileMenuOpen] = useState(false); // File 下拉菜单
    const [recentProjectsOpen, setRecentProjectsOpen] = useState(false); // 最近项目面板
    const [codeIndexStatus, setCodeIndexStatus] = useState(null);
    const [windowMaximized, setWindowMaximized] = useState(false); // 窗口最大化状态
    const [createProjectOpen, setCreateProjectOpen] = useState(false); // 创建项目对话框
    const [projectType, setProjectType] = useState("standard"); // 当前项目类型
    const [cleanCenterView, setCleanCenterView] = useState("chat"); // Clean 中栏视图
    const [cleanRightOpen, setCleanRightOpen] = useState(true); // Clean 右栏开关
    const [cleanViewFile, setCleanViewFile] = useState(null); // Clean 右栏查看的文件
    useEffect(() => {
        return editorStore.subscribe(() => setEditor({ ...editorStore.state }));
    }, []);
    // 启动时恢复 LLM 设置
    useEffect(() => {
        try {
            const raw = localStorage.getItem(STORAGE_KEY);
            if (raw) {
                const saved = JSON.parse(raw);
                agent.request("config/set", saved).catch(() => { });
            }
        }
        catch { }
    }, []);
    // 启动时恢复主题
    useEffect(() => {
        const theme = localStorage.getItem("udash_theme") || "dark";
        document.documentElement.setAttribute("data-theme", theme);
    }, []);
    useEffect(() => {
        agent.health()
            .then((r) => setAgentStatus(r.status))
            .catch(() => setAgentStatus("error"));
    }, []);
    // 启动时载入会话列表，取第一个会话作为当前会话
    useEffect(() => {
        agent.listSessions()
            .then((result) => {
            const sessions = result.sessions ?? [];
            if (sessions.length > 0) {
                setCurrentSessionId(sessions[0].id);
            }
        })
            .catch(() => { });
    }, []);
    // 监听 agent 活跃状态
    useEffect(() => {
        const u = agent.onActiveChange(setIsActive);
        return u;
    }, []);
    // 监听 agent 文件变更 → 自动打开
    useEffect(() => {
        const u = agent.onFileChanged(async (filePath) => {
            const result = await window.udash.fileRead(filePath);
            if (result.content !== undefined) {
                editorStore.openFile(filePath, result.content);
                // Clean 模式下同时在右侧文件面板显示，并自动打开右栏
                setCleanViewFile({ path: filePath, content: result.content });
                setCleanRightOpen(true);
            }
        });
        return u;
    }, []);
    // 启动时尝试自动打开上次关闭时的项目
    useEffect(() => {
        if (!initializing)
            return;
        const lastProject = getLastProject();
        if (lastProject) {
            openProject(lastProject).finally(() => setInitializing(false));
        }
        else {
            setInitializing(false);
        }
    }, [initializing]);
    // File 菜单点击外部关闭
    useEffect(() => {
        if (!fileMenuOpen)
            return;
        const handler = () => setFileMenuOpen(false);
        document.addEventListener("mousedown", handler);
        return () => document.removeEventListener("mousedown", handler);
    }, [fileMenuOpen]);
    // 监听 CodeSearch 索引进度
    useEffect(() => {
        return agent.onCodeIndexingChange((status) => {
            setCodeIndexStatus(status);
            // done 后不自动清除，保留"已完成"状态
        });
    }, []);
    // 监听窗口最大化状态
    useEffect(() => {
        window.udash.windowIsMaximized().then(setWindowMaximized);
        return window.udash.onWindowStateChange(setWindowMaximized);
    }, []);
    // 项目级设置同步：Info 项目推 project.json 中的 settings，非 Info 项目恢复全局设置
    function applyProjectSettings(type, config, metadata) {
        if (type === "info") {
            const settings = config?.settings;
            if (settings && Object.keys(settings).length > 0) {
                // 推送到后端（LLM/embedding 等配置）—— 不写 localStorage，Info 设置只存 project.json
                // 安全措施：settings 中若无 embeddingEnabled，显式关闭远程 embedding，防止前一个项目的配置残留
                const safeSettings = { ...settings };
                if (!("embeddingEnabled" in safeSettings)) {
                    safeSettings.embeddingEnabled = false;
                }
                agent.request("config/set", safeSettings).catch(() => { });
                // 应用外观设置到 DOM（theme/minimap 不属于后端 config，需前端单独处理）
                const theme = typeof settings.theme === "string" ? settings.theme : "dark";
                document.documentElement.setAttribute("data-theme", theme);
                if (typeof settings.minimapOn === "boolean") {
                    // 仅 DOM 级生效，不写 localStorage（避免污染全局设置，导致切回 Standard 时沿用 Info 的配置）
                }
                window.dispatchEvent(new CustomEvent("udash-minimap-change"));
                return;
            }
            // 兜底：Info 项目无显式设置时，应用干净默认配置，不继承上一个项目的设置
            const model = metadata?.vectorizationModel;
            agent.request("config/set", {
                permissionMode: "ask",
                maxToolLoops: 50,
                embeddingEnabled: model === "external",
                embeddingUrl: "",
                embeddingKey: "",
                embeddingModel: "text-embedding-3-small",
                localEmbeddingEnabled: model === "local",
                codeSearchEnabled: true,
                llmTaskDetectionEnabled: false,
                llmTaskDetectionAssistantChars: 300,
                hotWindowTurns: 8,
                warmWindowTurns: 12,
                maxTokens: 128000,
                targetTokens: 80000,
                skillsEnabled: false,
                skillsFolderPath: "",
                skillItems: [],
                rulesEnabled: false,
                ruleItems: [],
            }).catch(() => { });
            // 重置主题为默认暗色（不写 localStorage，避免污染全局设置）
            document.documentElement.setAttribute("data-theme", "dark");
            window.dispatchEvent(new CustomEvent("udash-minimap-change"));
        }
        else {
            // 非 Info 项目：恢复全局设置
            try {
                const raw = localStorage.getItem(STORAGE_KEY);
                if (raw) {
                    const saved = JSON.parse(raw);
                    agent.request("config/set", saved).catch(() => { });
                }
            }
            catch { }
            // 恢复主题
            const theme = localStorage.getItem("udash_theme") || "dark";
            document.documentElement.setAttribute("data-theme", theme);
            window.dispatchEvent(new CustomEvent("udash-minimap-change"));
        }
    }
    // 共享的项目打开逻辑
    async function openProject(folderPath, forceType, forceMetadata) {
        setOpeningProject(true);
        try {
            // 读取或确定项目类型
            let type = forceType || "standard";
            let metadata = forceMetadata;
            if (!forceType) {
                const config = await window.udash.projectReadConfig(folderPath);
                if (config && config.type) {
                    type = config.type;
                    metadata = config.metadata;
                }
                // 项目级设置：Info 项目优先用 project.json 中的 settings，否则推 vectorizationModel
                // 非 Info 项目恢复全局设置
                applyProjectSettings(type, config ?? undefined, metadata);
            }
            else {
                applyProjectSettings(type, undefined, metadata);
            }
            setProjectType(type);
            setWorkspaceRoot(folderPath);
            editorStore.setWorkspaceRoot(folderPath);
            agent.setWorkspace(folderPath);
            // 扫描目录
            const tree = await window.udash.scanDir(folderPath);
            editorStore.setFileTree(tree);
            // 切换到该项目的会话（有则选第一个，无则创建新会话）
            try {
                const result = await agent.listSessions(folderPath);
                const projectSessions = result.sessions ?? [];
                if (projectSessions.length > 0) {
                    setCurrentSessionId(projectSessions[0].id);
                }
                else {
                    const created = await agent.createSession(folderPath);
                    if (created?.sessionId)
                        setCurrentSessionId(created.sessionId);
                }
            }
            catch {
                // 会话操作失败不影响项目打开
            }
            // 持久化
            addRecentProject(folderPath, type, metadata);
            setLastProject(folderPath);
        }
        catch {
            // 打开失败：清理工作区，回退到欢迎页
            setWorkspaceRoot("");
            editorStore.setWorkspaceRoot("");
        }
        finally {
            setOpeningProject(false);
        }
    }
    // 创建项目完成后的回调
    const handleProjectCreated = useCallback(async (folderPath, type, metadata) => {
        setCreateProjectOpen(false);
        await openProject(folderPath, type, metadata);
    }, []);
    // 打开项目文件夹（工具栏按钮）
    const handleOpenFolder = useCallback(async () => {
        const folderPath = await window.udash.openFolder();
        if (!folderPath)
            return;
        await openProject(folderPath);
    }, []);
    // 从欢迎页打开项目（接收路径，无需弹框）
    const handleOpenProject = useCallback(async (folderPath) => {
        await openProject(folderPath);
    }, []);
    // Clean 模式：从文件树选择文件后读取并显示
    const handleCleanFileSelect = useCallback(async (filePath) => {
        try {
            const result = await window.udash.fileRead(filePath);
            if (result.content !== undefined) {
                setCleanViewFile({ path: filePath, content: result.content });
                setCleanRightOpen(true);
            }
        }
        catch {
            // ignore read errors
        }
    }, []);
    // Agent 完成文件操作后刷新文件树
    const handleRefreshTree = useCallback(async () => {
        if (!workspaceRoot)
            return;
        try {
            const tree = await window.udash.scanDir(workspaceRoot);
            editorStore.setFileTree(tree);
        }
        catch { /* ignore scan errors */ }
    }, [workspaceRoot]);
    // 点击文件树中的文件，直接通过 IPC 读取内容并打开
    const handleFileSelect = useCallback(async (filePath) => {
        const result = await window.udash.fileRead(filePath);
        if (result.content !== undefined) {
            editorStore.openFile(filePath, result.content);
        }
        else {
            editorStore.openFile(filePath, `// 无法读取 ${filePath}\n// ${result.error ?? "unknown error"}`);
        }
    }, []);
    // 启动中：等待检查上次项目
    if (initializing) {
        return (_jsx("div", { className: "app", style: { display: "flex", alignItems: "center", justifyContent: "center" }, children: _jsx("span", { style: {
                    fontSize: 32,
                    fontWeight: 700,
                    color: "var(--fg-dim)",
                    letterSpacing: 4,
                    userSelect: "none",
                    animation: "dash-blink 1.5s ease-in-out infinite",
                }, children: "CodeDash" }) }));
    }
    // 无项目：显示欢迎页
    if (!workspaceRoot) {
        return (_jsx("div", { className: "app", children: openingProject ? (_jsx("div", { style: { display: "flex", alignItems: "center", justifyContent: "center", height: "100%" }, children: _jsx("span", { style: {
                        fontSize: 32,
                        fontWeight: 700,
                        color: "var(--fg-dim)",
                        letterSpacing: 4,
                        userSelect: "none",
                        animation: "dash-blink 1.5s ease-in-out infinite",
                    }, children: "CodeDash" }) })) : settingsOpen ? (_jsx(SettingsPanel, { onClose: () => setSettingsOpen(false), projectType: projectType })) : createProjectOpen ? (_jsx(CreateProjectDialog, { onCreated: handleProjectCreated, onCancel: () => setCreateProjectOpen(false) })) : (_jsx(WelcomeScreen, { onOpenProject: handleOpenProject, onCreateProject: () => { setFileMenuOpen(false); setCreateProjectOpen(true); }, onOpenSettings: () => setSettingsOpen(true), opening: openingProject })) }));
    }
    // Clean 项目：使用 CleanLayout
    if (projectType === "clean") {
        return (_jsxs(_Fragment, { children: [createProjectOpen && (_jsx("div", { style: { position: "fixed", inset: 0, zIndex: 9999, background: "var(--bg)" }, children: _jsx(CreateProjectDialog, { onCreated: handleProjectCreated, onCancel: () => setCreateProjectOpen(false) }) })), recentProjectsOpen && (_jsx("div", { style: { position: "fixed", inset: 0, zIndex: 9999, background: "var(--bg)" }, children: _jsx(RecentProjectsPanel, { onOpenProject: (path) => { setRecentProjectsOpen(false); handleOpenProject(path); }, onClose: () => setRecentProjectsOpen(false) }) })), _jsx(CleanLayout, { workspaceRoot: workspaceRoot, currentSessionId: currentSessionId, projectType: projectType, agentStatus: agentStatus, codeIndexStatus: codeIndexStatus, windowMaximized: windowMaximized, isActive: isActive, sessionPanelOpen: sessionPanelOpen, settingsOpen: settingsOpen, fileMenuOpen: fileMenuOpen, recentProjectsOpen: recentProjectsOpen, centerView: cleanCenterView, rightOpen: cleanRightOpen, viewFile: cleanViewFile, fileTree: editor.fileTree, pendingChatInput: pendingChatInput, pendingFullMessage: pendingFullMessage, pendingAutoSend: pendingAutoSend, onSelectSession: setCurrentSessionId, onOpenProject: handleOpenProject, onNewChat: () => setCleanCenterView("chat"), onSkills: () => setCleanCenterView("skills"), onAutomation: () => setCleanCenterView("automation"), onCloseAutomation: () => setCleanCenterView("chat"), onSettings: () => setCleanCenterView("settings"), onCloseSettings: () => setCleanCenterView("chat"), onCloseRight: () => setCleanRightOpen(false), onOpenRight: () => setCleanRightOpen(true), onRefreshTree: handleRefreshTree, onSelectFile: handleCleanFileSelect, onOpenDiff: (d) => setDiffPanel(d), onClearPending: () => setPendingChatInput(null), onClearFullMessage: () => setPendingFullMessage(null), onClearAutoSend: () => setPendingAutoSend(null), onOpenFolder: handleOpenFolder, onExitProject: () => {
                        setWorkspaceRoot("");
                        editorStore.setWorkspaceRoot("");
                        clearLastProject();
                    }, onToggleFileMenu: () => setFileMenuOpen(!fileMenuOpen), onToggleSessions: () => setSessionPanelOpen(!sessionPanelOpen), onToggleRecentProjects: () => setRecentProjectsOpen(!recentProjectsOpen), onToggleSettings: () => setCleanCenterView(prev => prev === "settings" ? "chat" : "settings"), onCreateProject: () => { setFileMenuOpen(false); setCreateProjectOpen(true); }, onWindowMinimize: () => window.udash.windowMinimize(), onWindowMaximize: () => window.udash.windowMaximize(), onWindowClose: () => window.udash.windowClose() })] }));
    }
    return (_jsx(ErrorBoundary, { children: _jsxs("div", { className: "app", children: [createProjectOpen && (_jsx("div", { style: { position: "fixed", inset: 0, zIndex: 9999, background: "var(--bg)" }, children: _jsx(CreateProjectDialog, { onCreated: handleProjectCreated, onCancel: () => setCreateProjectOpen(false) }) })), _jsxs("div", { className: "toolbar", children: [_jsx("span", { className: "toolbar-title", children: "CodeDash" }), _jsxs("span", { className: "toolbar-status", children: ["Agent: ", agentStatus] }), workspaceRoot && (_jsxs("span", { className: "toolbar-path", children: [workspaceRoot.split(/[/\\]/).pop(), _jsx(ProjectTypeBadge, { type: projectType }), _jsx("span", { style: { fontSize: 10, opacity: 0.5, marginLeft: 8 }, children: workspaceRoot })] })), _jsx("div", { className: "toolbar-index-hint", children: !codeIndexStatus ? (_jsx("span", { className: "toolbar-index-text", children: "\u4EE3\u7801\u7D22\u5F15: \u5C31\u7EEA" })) : codeIndexStatus.phase === "done" ? (_jsxs("span", { className: "toolbar-index-text", style: { color: "var(--accent)" }, children: ["\u4EE3\u7801\u7D22\u5F15: \u5DF2\u5B8C\u6210 \u2713", codeIndexStatus.model ? ` (${codeIndexStatus.model.source === "local" ? "本地" : "远程"}:${codeIndexStatus.model.name})` : ""] })) : (_jsxs(_Fragment, { children: [_jsx("span", { className: "dot-pulse" }), _jsxs("span", { className: "toolbar-index-text", children: [codeIndexStatus.model ? `${codeIndexStatus.model.source === "local" ? "本地" : "远程"}:` : "", codeIndexStatus.phase === "scanning" && `扫描中...`, codeIndexStatus.phase === "chunking" && `分块中...`, codeIndexStatus.phase === "embedding" && `向量化 ${codeIndexStatus.percent}%`, codeIndexStatus.phase === "storing" && `写入索引...`] }), codeIndexStatus.phase === "embedding" && (_jsx("div", { className: "code-index-bar toolbar-index-bar", children: _jsx("div", { className: "code-index-fill", style: { width: `${codeIndexStatus.percent}%` } }) }))] })) }), _jsxs("div", { className: "toolbar-actions", children: [_jsxs("div", { style: { position: "relative" }, children: [_jsx("button", { className: "tb-btn", onClick: () => setFileMenuOpen(!fileMenuOpen), title: "File", children: "File" }), fileMenuOpen && (_jsxs("div", { style: {
                                                position: "absolute",
                                                left: 0,
                                                top: "100%",
                                                marginTop: 2,
                                                background: "var(--bg-lighter)",
                                                border: "1px solid var(--border)",
                                                borderRadius: 4,
                                                zIndex: 1000,
                                                boxShadow: "0 2px 12px rgba(0,0,0,0.3)",
                                                overflow: "hidden",
                                                minWidth: 150,
                                            }, onMouseDown: (e) => e.stopPropagation(), children: [_jsx("button", { onClick: () => { setFileMenuOpen(false); setRecentProjectsOpen(true); }, style: {
                                                        display: "block", width: "100%", textAlign: "left",
                                                        background: "none", border: "none",
                                                        borderBottom: "1px solid var(--border)",
                                                        color: "var(--fg)", padding: "7px 14px", fontSize: 12,
                                                        cursor: "pointer", fontFamily: "inherit",
                                                    }, children: "\u6700\u8FD1\u7684\u9879\u76EE" }), _jsx("button", { onClick: () => { setFileMenuOpen(false); setCreateProjectOpen(true); }, style: {
                                                        display: "block", width: "100%", textAlign: "left",
                                                        background: "none", border: "none",
                                                        borderBottom: "1px solid var(--border)",
                                                        color: "var(--fg)", padding: "7px 14px", fontSize: 12,
                                                        cursor: "pointer", fontFamily: "inherit",
                                                    }, children: "\u65B0\u5EFA\u9879\u76EE" }), _jsx("button", { onClick: () => { setFileMenuOpen(false); handleOpenFolder(); }, style: {
                                                        display: "block", width: "100%", textAlign: "left",
                                                        background: "none", border: "none",
                                                        borderBottom: "1px solid var(--border)",
                                                        color: "var(--fg)", padding: "7px 14px", fontSize: 12,
                                                        cursor: "pointer", fontFamily: "inherit",
                                                    }, children: "\u6253\u5F00\u9879\u76EE" }), _jsx("button", { onClick: () => {
                                                        setFileMenuOpen(false);
                                                        setWorkspaceRoot("");
                                                        editorStore.setWorkspaceRoot("");
                                                        clearLastProject();
                                                    }, style: {
                                                        display: "block", width: "100%", textAlign: "left",
                                                        background: "none", border: "none",
                                                        color: "var(--fg)", padding: "7px 14px", fontSize: 12,
                                                        cursor: "pointer", fontFamily: "inherit",
                                                    }, children: "\u9000\u51FA" })] }))] }), _jsx("button", { className: "tb-btn", onClick: () => {
                                        setSettingsOpen(true);
                                        if (sessionPanelOpen)
                                            setSessionPanelOpen(false);
                                    }, title: "LLM settings", children: "Settings" }), _jsx("button", { className: "tb-btn", onClick: () => {
                                        window.udash.openTerminal(workspaceRoot).catch((err) => {
                                            console.error("Failed to open terminal:", err);
                                        });
                                    }, title: "\u5728\u5916\u90E8\u7EC8\u7AEF\u6253\u5F00\u5F53\u524D\u9879\u76EE", children: "Terminal" }), _jsx("button", { className: `tb-btn ${sessionPanelOpen ? "active" : ""}`, onClick: () => {
                                        setSessionPanelOpen(!sessionPanelOpen);
                                        if (settingsOpen)
                                            setSettingsOpen(false);
                                    }, title: "Sessions", children: "Sessions" }), _jsx("span", { className: "win-ctrl-sep" }), _jsx("button", { className: "win-ctrl-btn", onClick: () => window.udash.windowMinimize(), title: "Minimize", children: _jsx("svg", { width: "11", height: "11", viewBox: "0 0 11 11", children: _jsx("rect", { x: "1", y: "5", width: "9", height: "1", fill: "currentColor" }) }) }), _jsx("button", { className: "win-ctrl-btn", onClick: () => window.udash.windowMaximize(), title: windowMaximized ? "Restore" : "Maximize", children: windowMaximized ? (_jsxs("svg", { width: "11", height: "11", viewBox: "0 0 11 11", children: [_jsx("rect", { x: "2.5", y: "0.5", width: "7", height: "7", fill: "none", stroke: "currentColor", strokeWidth: "1" }), _jsx("rect", { x: "0.5", y: "2.5", width: "7", height: "7", fill: "var(--bg-light)", stroke: "currentColor", strokeWidth: "1" })] })) : (_jsx("svg", { width: "11", height: "11", viewBox: "0 0 11 11", children: _jsx("rect", { x: "1", y: "1", width: "9", height: "9", fill: "none", stroke: "currentColor", strokeWidth: "1" }) })) }), _jsx("button", { className: "win-ctrl-btn win-close", onClick: () => window.udash.windowClose(), title: "Close", children: _jsxs("svg", { width: "11", height: "11", viewBox: "0 0 11 11", children: [_jsx("line", { x1: "1", y1: "1", x2: "10", y2: "10", stroke: "currentColor", strokeWidth: "1.2" }), _jsx("line", { x1: "10", y1: "1", x2: "1", y2: "10", stroke: "currentColor", strokeWidth: "1.2" })] }) })] })] }), _jsx("div", { className: "main-area", children: _jsxs(PanelGroup, { direction: "horizontal", children: [_jsx(Panel, { defaultSize: 18, minSize: 12, maxSize: 30, children: _jsx(FileTree, { root: editor.workspaceRoot, tree: editor.fileTree, onSelect: handleFileSelect, onRefresh: handleRefreshTree, onProjectSwitch: handleOpenProject }) }), _jsx(PanelResizeHandle, { className: "resize-handle" }), _jsx(Panel, { defaultSize: 50, minSize: 25, children: diffPanel ? (_jsx(DiffPanel, { diff: diffPanel, onClose: () => setDiffPanel(null) })) : sessionPanelOpen ? (_jsx(SessionPanel, { onClose: () => setSessionPanelOpen(false), currentSessionId: currentSessionId, onSelectSession: setCurrentSessionId, workspaceRoot: workspaceRoot, isActive: isActive })) : settingsOpen ? (_jsx(SettingsPanel, { onClose: () => setSettingsOpen(false), projectType: projectType })) : recentProjectsOpen ? (_jsx(RecentProjectsPanel, { onOpenProject: (path) => { setRecentProjectsOpen(false); handleOpenProject(path); }, onClose: () => setRecentProjectsOpen(false) })) : (_jsx("div", { className: "center-col", children: _jsx(EditorPanel, { openFiles: editor.openFiles, activeFile: editor.activeFile, fileContents: editor.fileContents, onSelectTab: (f) => editorStore.setActiveFile(f), onCloseTab: (f) => editorStore.closeFile(f), onAddToChat: (display, full) => {
                                            setPendingChatInput(display);
                                            setPendingFullMessage(full);
                                        }, onEditWithAgent: (text) => setPendingAutoSend(text) }) })) }), _jsx(PanelResizeHandle, { className: "resize-handle" }), _jsx(Panel, { defaultSize: 32, minSize: 20, children: _jsx(ErrorBoundary, { children: _jsx(ChatPanel, { currentSessionId: currentSessionId, onRefreshTree: handleRefreshTree, onOpenDiff: (d) => setDiffPanel(d), pendingInput: pendingChatInput, onClearPending: () => setPendingChatInput(null), pendingFullMessage: pendingFullMessage, onClearFullMessage: () => setPendingFullMessage(null), pendingAutoSend: pendingAutoSend, onClearAutoSend: () => setPendingAutoSend(null) }, workspaceRoot) }) })] }) })] }) }));
}
