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
import GitPanel from "./components/GitPanel";
import ProjectTypeBadge from "./components/ProjectTypeBadge";
import { agent, type ToolDiff } from "./store/agent";
import { editorStore, type EditorState } from "./store/editor";
import { gitStore } from "./store/git";
import {
  getLastProject,
  setLastProject,
  addRecentProject,
  clearLastProject,
  type ProjectType,
  type ProjectMetadata,
} from "./store/projects";
import {
  getRecentProjectByPath,
  updateRecentProjectType,
} from "./store/projects";
import CreateProjectDialog from "./components/CreateProjectDialog";
import CleanLayout from "./components/CleanLayout";
import LearnLayout from "./components/LearnLayout";
import LangfuseLayout from "./components/LangfuseLayout";
import NotificationToast from "./components/NotificationToast";
import BrowserOverlay from "./components/BrowserOverlay";
import { initLocale, registerPack, t, useT } from "./i18n";
import zhCN from "./i18n/zh-CN";
import enUS from "./i18n/en-US";

const STORAGE_KEY = "udash_settings";

export default function App() {
  const [editor, setEditor] = useState<Readonly<EditorState>>(editorStore.state);
  const [sessionPanelOpen, setSessionPanelOpen] = useState(false);

  const [settingsOpen, setSettingsOpen] = useState(false);
  const [diffPanel, setDiffPanel] = useState<ToolDiff | null>(null);
  const [agentStatus, setAgentStatus] = useState<string>("connecting");
  const [workspaceRoot, setWorkspaceRoot] = useState<string>("");
  const [currentSessionId, setCurrentSessionId] = useState<string>("default");
  const [isActive, setIsActive] = useState(false);
  const [initializing, setInitializing] = useState(true);   // 启动时检查上次项目
  const [openingProject, setOpeningProject] = useState(false); // 正在打开项目
  const [pendingChatInput, setPendingChatInput] = useState<string | null>(null); // 编辑器选区→聊天（显示用）
  const [pendingFullMessage, setPendingFullMessage] = useState<string | null>(null); // 实际发送给Agent的内容
  const [pendingAutoSend, setPendingAutoSend] = useState<string | null>(null); // 编辑器Edit→Agent自动发送
  const [fileMenuOpen, setFileMenuOpen] = useState(false); // File 下拉菜单
  const [recentProjectsOpen, setRecentProjectsOpen] = useState(false); // 最近项目面板
  const [codeIndexStatus, setCodeIndexStatus] = useState<{ phase: string; percent: number; currentFile?: string; model?: { source: string; name: string } } | null>(null);
  const [windowMaximized, setWindowMaximized] = useState(false); // 窗口最大化状态
  const [browserFollow, setBrowserFollow] = useState(() => localStorage.getItem("udash_browser_follow") === "on"); // 浏览器跟随
  const [navigateBrowserTo, setNavigateBrowserTo] = useState<string | null>(null); // Agent 浏览器导航目标
  const [createProjectOpen, setCreateProjectOpen] = useState(false); // 创建项目对话框
  const [projectType, setProjectType] = useState<ProjectType>("standard"); // 当前项目类型
  const [cleanCenterView, setCleanCenterView] = useState<"chat" | "settings" | "skills" | "automation" | "plugins">("chat"); // Clean 中栏视图
  const [cleanRightOpen, setCleanRightOpen] = useState(true); // Clean 右栏开关
  type FileViewState = { path: string; content: string } | null;
  const [cleanViewFile, setCleanViewFile] = useState<FileViewState>(null); // Clean 右栏查看的文件
  const [gitPanelOpen, setGitPanelOpen] = useState(false); // Git 面板
  /**
   * 进 Langfuse 控制台之前的那个项目（有就显示「返回」按钮）。
   *
   * 只在"从某个项目点进控制台"时才有值：从欢迎页进入、或在控制台里退回欢迎页再进来，
   * 都不会凭空造一个返回目标 —— 记着一个已经不成立的来源比没有按钮更容易误导人。
   *
   * 持久化到 localStorage：控制台是"上次打开的项目"，重启应用会直接落在它里面，
   * 这时候「返回」比"退出 → 欢迎页 → 最近项目"方便得多。
   */
  const [returnProject, setReturnProject] = useState<{ path: string; type: ProjectType } | null>(() => {
    try {
      const raw = localStorage.getItem("udash_langfuse_return_project");
      if (!raw) return null;
      const parsed = JSON.parse(raw) as { path?: unknown; type?: unknown };
      return typeof parsed?.path === "string" && typeof parsed?.type === "string"
        ? { path: parsed.path, type: parsed.type as ProjectType }
        : null;
    } catch {
      return null;
    }
  });

  useEffect(() => {
    return editorStore.subscribe(() => setEditor({ ...editorStore.state }));
  }, []);

  // 持久化「返回项目」：控制台重启后也能一键回到进来之前那个项目
  useEffect(() => {
    try {
      if (returnProject) localStorage.setItem("udash_langfuse_return_project", JSON.stringify(returnProject));
      else localStorage.removeItem("udash_langfuse_return_project");
    } catch {
      // 存不进去不影响使用，最多是重启后不显示返回按钮
    }
  }, [returnProject]);

  // 启动时恢复 LLM 设置
  useEffect(() => {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const saved = JSON.parse(raw);
        agent.request("config/set", saved).catch(() => {});
      }
    } catch {}
  }, []);

  // 启动时恢复主题
  useEffect(() => {
    const theme = localStorage.getItem("udash_theme") || "dark";
    document.documentElement.setAttribute("data-theme", theme);
  }, []);

  // 启动时初始化 i18n 语言（预先注册所有语言包，保证 initLocale 能找到）
  useEffect(() => {
    registerPack(zhCN);
    registerPack(enUS);
    initLocale();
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
      .catch(() => {});
  }, []);

  // 持久化当前活跃会话，下次打开同项目时自动恢复
  useEffect(() => {
    if (currentSessionId !== "default" && workspaceRoot) {
      const lastKey = "udash_last_session_" + workspaceRoot.replace(/[\\/]/g, "_");
      localStorage.setItem(lastKey, currentSessionId);
    }
  }, [currentSessionId, workspaceRoot]);

  // 监听 agent 活跃状态
  useEffect(() => {
    const u = agent.onActiveChange(setIsActive);
    return u;
  }, []);

  // 监听 agent 文件变更 → 自动打开
  useEffect(() => {
    const u = agent.onFileChanged(async (filePath: string) => {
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
    if (!initializing) return;
    const lastProject = getLastProject();
    if (lastProject) {
      openProject(lastProject).finally(() => setInitializing(false));
    } else {
      setInitializing(false);
    }
  }, [initializing]);

  // File 菜单点击外部关闭
  useEffect(() => {
    if (!fileMenuOpen) return;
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
  function applyProjectSettings(
    type: ProjectType,
    config: Record<string, unknown> | undefined,
    metadata: ProjectMetadata | undefined,
  ) {
    if (type === "info") {
      const settings = (config as any)?.settings as Record<string, unknown> | undefined;
      if (settings && Object.keys(settings).length > 0) {
        // 推送到后端（LLM/embedding 等配置）—— 不写 localStorage，Info 设置只存 project.json
        // 安全措施：settings 中若无 embeddingEnabled，显式关闭远程 embedding，防止前一个项目的配置残留
        const safeSettings = { ...settings };
        if (!("embeddingEnabled" in safeSettings)) {
          safeSettings.embeddingEnabled = false;
        }
        agent.request("config/set", safeSettings).catch(() => {});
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
      }).catch(() => {});
      // 重置主题为默认暗色（不写 localStorage，避免污染全局设置）
      document.documentElement.setAttribute("data-theme", "dark");
      window.dispatchEvent(new CustomEvent("udash-minimap-change"));
    } else {
      // 非 Info 项目：恢复全局设置
      try {
        const raw = localStorage.getItem(STORAGE_KEY);
        if (raw) {
          const saved = JSON.parse(raw);
          agent.request("config/set", saved).catch(() => {});
        }
      } catch {}
      // 恢复主题
      const theme = localStorage.getItem("udash_theme") || "dark";
      document.documentElement.setAttribute("data-theme", theme);
      window.dispatchEvent(new CustomEvent("udash-minimap-change"));
    }
  }

  // 共享的项目打开逻辑
  async function openProject(folderPath: string, forceType?: ProjectType, forceMetadata?: ProjectMetadata) {
    setOpeningProject(true);
    try {
      // 打开了别的项目（不是控制台）→ 之前记的"返回目标"就不成立了，清掉，
      // 免得下次进控制台时按钮指向一个用户早就离开的项目
      if (forceType !== "langfuse") setReturnProject((prev) => (prev ? null : prev));
      // 读取或确定项目类型
      let type: ProjectType = forceType || "standard";
      let metadata: ProjectMetadata | undefined = forceMetadata;

      if (!forceType) {
        const config = await window.udash.projectReadConfig(folderPath);
        if (config && config.type) {
          type = config.type as ProjectType;
          metadata = config.metadata as ProjectMetadata | undefined;
        }
        // 项目级设置：Info 项目优先用 project.json 中的 settings，否则推 vectorizationModel
        // 非 Info 项目恢复全局设置
        applyProjectSettings(type, config ?? undefined, metadata);
      } else {
        applyProjectSettings(type, undefined, metadata);
      }

      setProjectType(type);
      setWorkspaceRoot(folderPath);
      editorStore.setWorkspaceRoot(folderPath);
      // learn 的虚拟文档只在 learn 项目里有效，切走时清掉，避免残留失效标签
      if (type !== "learn") editorStore.closeAllVirtualDocs();

      // Agent 的工作目录：
      //  - learn 项目 → 左栏「文件夹」那一段的资料目录（<root>/files）。
      //    否则模型建资料文件（尤其是相对路径）会落在知识库根目录，
      //    用户在左栏的文件夹里怎么刷新都看不到。题库数据库等内部文件仍在根目录。
      //  - 其它项目 → 项目根目录。
      let agentRoot = folderPath;
      if (type === "learn") {
        try {
          const { filesDir } = await window.udash.learnRoot();
          if (filesDir) agentRoot = filesDir;
        } catch {
          // 目录还没初始化时忽略，保持根目录
        }
      }
      agent.setWorkspace(agentRoot, type);

      // 扫描目录
      const tree = await window.udash.scanDir(folderPath);
      editorStore.setFileTree(tree);

      // 自动打开 Git 仓库
      gitStore.open(folderPath).catch(() => {});

      // 切换到该项目的会话（优先上次活跃的，否则选第一个，无则创建新会话）
      //
      // Langfuse 项目跳过这一步：它是评测/追踪控制台，本身不需要一个"当前会话"，
      // 它的任务面板会在需要时按目标工作区自行创建会话。在这里顺手建一个，
      // 只会在会话列表里留下一个空会话，反而干扰用户。
      if (type !== "langfuse") {
        try {
          const result = await agent.listSessions(folderPath);
          const projectSessions = result.sessions ?? [];
          if (projectSessions.length > 0) {
            // 优先读取上次活跃的会话
            const lastKey = "udash_last_session_" + folderPath.replace(/[\\/]/g, "_");
            const lastId = localStorage.getItem(lastKey);
            const found = lastId && projectSessions.find((s: any) => s.id === lastId);
            setCurrentSessionId(found ? found.id : projectSessions[0].id);
          } else {
            const created = await agent.createSession(folderPath);
            if (created?.sessionId) setCurrentSessionId(created.sessionId);
          }
        } catch {
          // 会话操作失败不影响项目打开
        }
      }

      // 持久化
      addRecentProject(folderPath, type, metadata);
      setLastProject(folderPath);
    } catch {
      // 打开失败：清理工作区，回退到欢迎页
      setWorkspaceRoot("");
      editorStore.setWorkspaceRoot("");
    } finally {
      setOpeningProject(false);
    }
  }

  // 创建项目完成后的回调
  const handleProjectCreated = useCallback(
    async (folderPath: string, type: ProjectType, metadata?: ProjectMetadata) => {
      setCreateProjectOpen(false);
      await openProject(folderPath, type, metadata);
    },
    [],
  );

  // 打开项目文件夹（工具栏按钮）
  const handleOpenFolder = useCallback(async () => {
    const folderPath = await window.udash.openFolder();
    if (!folderPath) return;
    await openProject(folderPath);
  }, []);

  // 从欢迎页打开项目（接收路径，无需弹框）
  const handleOpenProject = useCallback(async (folderPath: string) => {
    await openProject(folderPath);
  }, []);

  // 打开 learn 模式（全局单例：先幂等初始化固定目录，再按 learn 类型打开）
  const handleOpenLearn = useCallback(async () => {
    try {
      const { root } = await window.udash.learnInit();
      await openProject(root, "learn", { singleton: true });
    } catch {
      // 初始化失败则停留在欢迎页
    }
  }, []);

  // 打开 Langfuse 模式（全局单例：先幂等初始化固定目录，再按 langfuse 类型打开）
  const handleOpenLangfuse = useCallback(async () => {
    // 记住"从哪个项目进来的"，控制台顶栏就能给一个「返回 <项目>」。
    // 从欢迎页进来时没有来源项目，这里自然记住 null，按钮也就不显示。
    setReturnProject(
      workspaceRoot && projectType !== "langfuse" ? { path: workspaceRoot, type: projectType } : null,
    );
    try {
      const { root } = await window.udash.langfuseInit();
      await openProject(root, "langfuse", { singleton: true });
    } catch {
      // 初始化失败则停留在欢迎页
    }
  }, [workspaceRoot, projectType]);

  /** 从控制台回到进来之前那个项目（不带 forceType，让它照常读项目自己的 config） */
  const handleReturnToProject = useCallback(async () => {
    const target = returnProject;
    if (!target) return;
    setReturnProject(null);
    await openProject(target.path);
  }, [returnProject]);

  // Clean 模式：从文件树选择文件后读取并显示
  const handleCleanFileSelect = useCallback(async (filePath: string) => {
    try {
      const result = await window.udash.fileRead(filePath);
      if (result.content !== undefined) {
        setCleanViewFile({ path: filePath, content: result.content });
        setCleanRightOpen(true);
      }
    } catch {
      // ignore read errors
    }
  }, []);

  // Agent 完成文件操作后刷新文件树
  const handleRefreshTree = useCallback(async () => {
    if (!workspaceRoot) return;
    try {
      const tree = await window.udash.scanDir(workspaceRoot);
      editorStore.setFileTree(tree);
    } catch { /* ignore scan errors */ }
  }, [workspaceRoot]);

  // 点击文件树中的文件，直接通过 IPC 读取内容并打开
  const handleFileSelect = useCallback(async (filePath: string) => {
    const result = await window.udash.fileRead(filePath);
    if (result.content !== undefined) {
      editorStore.openFile(filePath, result.content);
    } else {
      editorStore.openFile(filePath, `// 无法读取 ${filePath}\n// ${result.error ?? "unknown error"}`);
    }
  }, []);

  // 启动中：等待检查上次项目
  if (initializing) {
    return (
      <div className="app" style={{ display: "flex", alignItems: "center", justifyContent: "center" }}>
        <span style={{
          fontSize: 32,
          fontWeight: 700,
          color: "var(--fg-dim)",
          letterSpacing: 4,
          userSelect: "none",
          animation: "dash-blink 1.5s ease-in-out infinite",
        }}>
          CodeDash
        </span>
      </div>
    );
  }

  // 无项目：显示欢迎页
  if (!workspaceRoot) {
    return (
      <div className="app">
        {openingProject ? (
          <div style={{ display: "flex", alignItems: "center", justifyContent: "center", height: "100%" }}>
            <span style={{
              fontSize: 32,
              fontWeight: 700,
              color: "var(--fg-dim)",
              letterSpacing: 4,
              userSelect: "none",
              animation: "dash-blink 1.5s ease-in-out infinite",
            }}>
              CodeDash
            </span>
          </div>
        ) : settingsOpen ? (
          <SettingsPanel onClose={() => setSettingsOpen(false)} projectType={projectType} />
        ) : createProjectOpen ? (
          <CreateProjectDialog
            onCreated={handleProjectCreated}
            onCancel={() => setCreateProjectOpen(false)}
          />
        ) : (
          <WelcomeScreen
            onOpenProject={handleOpenProject}
            onCreateProject={() => { setFileMenuOpen(false); setCreateProjectOpen(true); }}
            onOpenLearn={handleOpenLearn}
            onOpenLangfuse={handleOpenLangfuse}
            onOpenSettings={() => setSettingsOpen(true)}
            opening={openingProject}
          />
        )}
      </div>
    );
  }

  // learn 项目：使用 LearnLayout
  if (projectType === "learn") {
    return (
      <LearnLayout
        workspaceRoot={workspaceRoot}
        currentSessionId={currentSessionId}
        projectType={projectType}
        agentStatus={agentStatus}
        codeIndexStatus={codeIndexStatus}
        windowMaximized={windowMaximized}
        isActive={isActive}
        sessionPanelOpen={sessionPanelOpen}
        browserFollow={browserFollow}
        navigateBrowserTo={navigateBrowserTo}
        onSelectSession={setCurrentSessionId}
        onOpenProject={handleOpenProject}
        onRefreshTree={handleRefreshTree}
        onOpenDiff={(d) => setDiffPanel(d)}
        onBrowserNavigate={(url) => setNavigateBrowserTo(url)}
        onBrowserNavigated={() => setNavigateBrowserTo(null)}
        onToggleSessions={() => setSessionPanelOpen((v) => !v)}
        onOpenLangfuse={handleOpenLangfuse}
        onExitProject={() => {
          editorStore.closeAllVirtualDocs();
          setWorkspaceRoot("");
          editorStore.setWorkspaceRoot("");
          gitStore.close();
          clearLastProject();
        }}
        onCreateProject={() => { setFileMenuOpen(false); setCreateProjectOpen(true); }}
        onWindowMinimize={() => window.udash.windowMinimize()}
        onWindowMaximize={() => window.udash.windowMaximize()}
        onWindowClose={() => window.udash.windowClose()}
      />
    );
  }

  // Langfuse 项目：使用 LangfuseLayout（自带 Tailwind 隔离区，不复用 App.css）
  if (projectType === "langfuse") {
    return (
      <LangfuseLayout
        workspaceRoot={workspaceRoot}
        isActive={isActive}
        windowMaximized={windowMaximized}
        returnProjectName={returnProject ? returnProject.path.split(/[/\\]/).filter(Boolean).pop() ?? "" : ""}
        onReturnToProject={returnProject ? () => void handleReturnToProject() : undefined}
        onExitProject={() => {
          setWorkspaceRoot("");
          editorStore.setWorkspaceRoot("");
          gitStore.close();
          clearLastProject();
        }}
        onWindowMinimize={() => window.udash.windowMinimize()}
        onWindowMaximize={() => window.udash.windowMaximize()}
        onWindowClose={() => window.udash.windowClose()}
      />
    );
  }

  // Clean 项目：使用 CleanLayout
  if (projectType === "clean") {
    return (
      <>
        {createProjectOpen && (
          <div style={{ position: "fixed", inset: 0, zIndex: 9999, background: "var(--bg)" }}>
            <CreateProjectDialog
              onCreated={handleProjectCreated}
              onCancel={() => setCreateProjectOpen(false)}
            />
          </div>
        )}
        {recentProjectsOpen && (
          <div style={{ position: "fixed", inset: 0, zIndex: 9999, background: "var(--bg)" }}>
            <RecentProjectsPanel
              onOpenProject={(path) => { setRecentProjectsOpen(false); handleOpenProject(path); }}
              onClose={() => setRecentProjectsOpen(false)}
            />
          </div>
        )}
        <CleanLayout
          workspaceRoot={workspaceRoot}
        currentSessionId={currentSessionId}
        projectType={projectType}
        agentStatus={agentStatus}
        codeIndexStatus={codeIndexStatus}
        windowMaximized={windowMaximized}
        isActive={isActive}
        sessionPanelOpen={sessionPanelOpen}
        settingsOpen={settingsOpen}
        fileMenuOpen={fileMenuOpen}
        recentProjectsOpen={recentProjectsOpen}
        centerView={cleanCenterView}
        rightOpen={cleanRightOpen}
        viewFile={cleanViewFile}
        fileTree={editor.fileTree}
        pendingChatInput={pendingChatInput}
        pendingFullMessage={pendingFullMessage}
        pendingAutoSend={pendingAutoSend}
        onSelectSession={setCurrentSessionId}
        onOpenProject={handleOpenProject}
        onNewChat={() => setCleanCenterView("chat")}
        onSkills={() => setCleanCenterView("plugins")}
        onAutomation={() => setCleanCenterView("automation")}
        onCloseAutomation={() => setCleanCenterView("chat")}
        onSettings={() => setCleanCenterView("settings")}
        onCloseSettings={() => setCleanCenterView("chat")}
        onCloseRight={() => setCleanRightOpen(false)}
        onOpenRight={() => setCleanRightOpen(true)}
        onRefreshTree={handleRefreshTree}
        onSelectFile={handleCleanFileSelect}
        onOpenDiff={(d) => setDiffPanel(d)}
        onBrowserNavigate={(url) => setNavigateBrowserTo(url)}
        browserFollow={browserFollow}
        onClearPending={() => setPendingChatInput(null)}
        onClearFullMessage={() => setPendingFullMessage(null)}
        onClearAutoSend={() => setPendingAutoSend(null)}
        onOpenFolder={handleOpenFolder}
        onExitProject={() => {
          setWorkspaceRoot("");
          editorStore.setWorkspaceRoot("");
          clearLastProject();
        }}
        onToggleFileMenu={() => setFileMenuOpen(!fileMenuOpen)}
        
        onToggleSessions={() => setSessionPanelOpen(!sessionPanelOpen)}
        onOpenLangfuse={handleOpenLangfuse}
        onToggleRecentProjects={() => setRecentProjectsOpen(!recentProjectsOpen)}
        onToggleSettings={() => setCleanCenterView(prev => prev === "settings" ? "chat" : "settings")}
        onCreateProject={() => { setFileMenuOpen(false); setCreateProjectOpen(true); }}
        onWindowMinimize={() => window.udash.windowMinimize()}
        onWindowMaximize={() => window.udash.windowMaximize()}
        onWindowClose={() => window.udash.windowClose()}
      />
    <NotificationToast />
    <BrowserOverlay />
    </>
  );
}

  return (
    <ErrorBoundary>
    <div className="app">
      {createProjectOpen && (
        <div style={{ position: "fixed", inset: 0, zIndex: 9999, background: "var(--bg)" }}>
          <CreateProjectDialog
            onCreated={handleProjectCreated}
            onCancel={() => setCreateProjectOpen(false)}
          />
        </div>
      )}
      {/* 顶栏 */}
      <div className="toolbar">
        <img className="toolbar-logo" src="/icon-codedash.svg" alt="CodeDash" />
        <span className="toolbar-status">Agent: {agentStatus}</span>
        {workspaceRoot && (
          <span className="toolbar-path">
            {workspaceRoot.split(/[/\\]/).pop()}
            <ProjectTypeBadge type={projectType} />
            <span style={{ fontSize: 10, opacity: 0.5, marginLeft: 8 }}>{workspaceRoot}</span>
          </span>
        )}
        {/* CodeSearch 索引状态 — 始终渲染 */}
        <div className="toolbar-index-hint">
          {!codeIndexStatus ? (
            <span className="toolbar-index-text">代码索引: 就绪</span>
          ) : codeIndexStatus.phase === "done" ? (
            <span className="toolbar-index-text" style={{ color: "var(--accent)" }}>
              代码索引: 已完成 ✓
              {codeIndexStatus.model ? ` (${codeIndexStatus.model.source === "local" ? "本地" : "远程"}:${codeIndexStatus.model.name})` : ""}
            </span>
          ) : (
            <>
              <span className="dot-pulse" />
              <span className="toolbar-index-text">
                {codeIndexStatus.model ? `${codeIndexStatus.model.source === "local" ? "本地" : "远程"}:` : ""}
                {codeIndexStatus.phase === "scanning" && `扫描中...`}
                {codeIndexStatus.phase === "chunking" && `分块中...`}
                {codeIndexStatus.phase === "embedding" && `向量化 ${codeIndexStatus.percent}%`}
                {codeIndexStatus.phase === "storing" && `写入索引...`}
              </span>
              {codeIndexStatus.phase === "embedding" && (
                <div className="code-index-bar toolbar-index-bar">
                  <div className="code-index-fill" style={{ width: `${codeIndexStatus.percent}%` }} />
                </div>
              )}
            </>
          )}
        </div>
        <div className="toolbar-actions">
          {/* File 下拉菜单 */}
          <div style={{ position: "relative" }}>
            <button className="tb-btn" onClick={() => setFileMenuOpen(!fileMenuOpen)} title="File">
              File
            </button>
            {fileMenuOpen && (
              <div
                style={{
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
                }}
                onMouseDown={(e) => e.stopPropagation()}
              >
                <button
                  onClick={() => { setFileMenuOpen(false); setRecentProjectsOpen(true); }}
                  style={{
                    display: "block", width: "100%", textAlign: "left",
                    background: "none", border: "none",
                    borderBottom: "1px solid var(--border)",
                    color: "var(--fg)", padding: "7px 14px", fontSize: 12,
                    cursor: "pointer", fontFamily: "inherit",
                  }}
                >
                  {t("filemenu.recentProjects")}
                </button>
                <button
                  onClick={() => { setFileMenuOpen(false); setCreateProjectOpen(true); }}
                  style={{
                    display: "block", width: "100%", textAlign: "left",
                    background: "none", border: "none",
                    borderBottom: "1px solid var(--border)",
                    color: "var(--fg)", padding: "7px 14px", fontSize: 12,
                    cursor: "pointer", fontFamily: "inherit",
                  }}
                >
                  {t("filemenu.newProject")}
                </button>
                <button
                  onClick={() => { setFileMenuOpen(false); handleOpenFolder(); }}
                  style={{
                    display: "block", width: "100%", textAlign: "left",
                    background: "none", border: "none",
                    borderBottom: "1px solid var(--border)",
                    color: "var(--fg)", padding: "7px 14px", fontSize: 12,
                    cursor: "pointer", fontFamily: "inherit",
                  }}
                >
                  {t("filemenu.openProject")}
                </button>
                <button
                  onClick={() => {
                    setFileMenuOpen(false);
                    setWorkspaceRoot("");
                    editorStore.setWorkspaceRoot("");
                    gitStore.close();
                    clearLastProject();
                  }}
                  style={{
                    display: "block", width: "100%", textAlign: "left",
                    background: "none", border: "none",
                    color: "var(--fg)", padding: "7px 14px", fontSize: 12,
                    cursor: "pointer", fontFamily: "inherit",
                  }}
                >
                  {t("filemenu.quit")}
                </button>
              </div>
            )}
          </div>
          <button
            className="tb-btn"
            onClick={() => {
              setSettingsOpen(true);
              if (sessionPanelOpen) setSessionPanelOpen(false);
            }}
            title="LLM settings"
          >
            Settings
          </button>
          <button
            className="tb-btn"
            onClick={() => {
              window.udash.openTerminal(workspaceRoot).catch((err: any) => {
                console.error("Failed to open terminal:", err);
              });
            }}
            title="在外部终端打开当前项目"
          >
            Terminal
          </button>
          <button
            className={`tb-btn ${sessionPanelOpen ? "active" : ""}`}
            onClick={() => {
              setSessionPanelOpen(!sessionPanelOpen);
              if (settingsOpen) setSettingsOpen(false);
            }}
            title="Sessions"
          >
            Sessions
          </button>
          <button
            className={`tb-btn ${gitPanelOpen ? "active" : ""}`}
            onClick={() => {
              setGitPanelOpen(!gitPanelOpen);
              if (settingsOpen) setSettingsOpen(false);
              if (sessionPanelOpen) setSessionPanelOpen(false);
            }}
            title="Git"
          >
            Git
          </button>
          {/* 进 Langfuse 控制台：它是全局单例项目（评测 / 追踪），
              不是在当前项目里开个面板 —— 点了会整块切到那个项目，当前项目进"最近项目" */}
          <button className="tb-btn" onClick={() => void handleOpenLangfuse()} title="打开 Langfuse 控制台">
            Langfuse
          </button>
          <span className="win-ctrl-sep" />
          <button className="win-ctrl-btn" onClick={() => window.udash.windowMinimize()} title="Minimize">
            <svg width="11" height="11" viewBox="0 0 11 11"><rect x="1" y="5" width="9" height="1" fill="currentColor"/></svg>
          </button>
          <button className="win-ctrl-btn" onClick={() => window.udash.windowMaximize()} title={windowMaximized ? "Restore" : "Maximize"}>
            {windowMaximized ? (
              <svg width="11" height="11" viewBox="0 0 11 11"><rect x="2.5" y="0.5" width="7" height="7" fill="none" stroke="currentColor" strokeWidth="1"/><rect x="0.5" y="2.5" width="7" height="7" fill="var(--bg-light)" stroke="currentColor" strokeWidth="1"/></svg>
            ) : (
              <svg width="11" height="11" viewBox="0 0 11 11"><rect x="1" y="1" width="9" height="9" fill="none" stroke="currentColor" strokeWidth="1"/></svg>
            )}
          </button>
          <button className="win-ctrl-btn win-close" onClick={() => window.udash.windowClose()} title="Close">
            <svg width="11" height="11" viewBox="0 0 11 11"><line x1="1" y1="1" x2="10" y2="10" stroke="currentColor" strokeWidth="1.2"/><line x1="10" y1="1" x2="1" y2="10" stroke="currentColor" strokeWidth="1.2"/></svg>
          </button>
        </div>
      </div>

      <div className="main-area">
        <PanelGroup direction="horizontal">
          {/* 左侧: 文件树 */}
          <Panel defaultSize={18} minSize={12} maxSize={30}>
            <FileTree
              root={editor.workspaceRoot}
              tree={editor.fileTree}
              onSelect={handleFileSelect}
              onRefresh={handleRefreshTree}
              onProjectSwitch={handleOpenProject}
              browserFollow={browserFollow}
              onToggleBrowserFollow={() => {
                const next = !browserFollow;
                localStorage.setItem("udash_browser_follow", next ? "on" : "off");
                setBrowserFollow(next);
              }}
            />
          </Panel>
          <PanelResizeHandle className="resize-handle" />

          {/* 中间: 编辑器 / Session / 设置 / Diff */}
          <Panel defaultSize={50} minSize={25}>
            {diffPanel ? (
              <DiffPanel diff={diffPanel} onClose={() => setDiffPanel(null)} />
            ) : gitPanelOpen ? (
              <GitPanel
                rootPath={workspaceRoot}
                onClose={() => setGitPanelOpen(false)}
              />
            ) : settingsOpen ? (
              <SettingsPanel onClose={() => setSettingsOpen(false)} projectType={projectType} />
            ) : recentProjectsOpen ? (
              <RecentProjectsPanel
                onOpenProject={(path) => { setRecentProjectsOpen(false); handleOpenProject(path); }}
                onClose={() => setRecentProjectsOpen(false)}
              />
            ) : (
              <div className="center-col">
                <EditorPanel
                  openFiles={editor.openFiles}
                  activeFile={editor.activeFile}
                  fileContents={editor.fileContents}
                  onSelectTab={(f) => editorStore.setActiveFile(f)}
                  onCloseTab={(f) => editorStore.closeFile(f)}
                  onAddToChat={(display, full) => {
                    setPendingChatInput(display);
                    setPendingFullMessage(full);
                  }}
                  onEditWithAgent={(text) => setPendingAutoSend(text)}
                  navigateBrowserTo={navigateBrowserTo}
                  onBrowserNavigated={() => setNavigateBrowserTo(null)}
                />
              </div>
            )}
          </Panel>
          <PanelResizeHandle className="resize-handle" />

          {/* 右侧: 聊天 */}
          <Panel defaultSize={32} minSize={20}>
            <ErrorBoundary>
              <ChatPanel
                key={workspaceRoot}
                currentSessionId={currentSessionId}
                onRefreshTree={handleRefreshTree}
                onOpenDiff={(d) => setDiffPanel(d)}
                onBrowserNavigate={(url) => setNavigateBrowserTo(url)}
                browserFollow={browserFollow}
                pendingInput={pendingChatInput}
                onClearPending={() => setPendingChatInput(null)}
                pendingFullMessage={pendingFullMessage}
                onClearFullMessage={() => setPendingFullMessage(null)}
                pendingAutoSend={pendingAutoSend}
                onClearAutoSend={() => setPendingAutoSend(null)}
              />
            </ErrorBoundary>
          </Panel>
        </PanelGroup>
      </div>
    </div>
    {sessionPanelOpen && (<>
      <div
        style={{
          position: "fixed",
          inset: 0,
          zIndex: 999,
          background: "rgba(0,0,0,0.3)",
        }}
        onClick={() => setSessionPanelOpen(false)}
      />
      <div
        style={{
          position: "fixed",
          top: 0,
          right: 0,
          bottom: 0,
          width: 320,
          zIndex: 1000,
          background: "var(--bg)",
          borderLeft: "1px solid var(--border)",
          boxShadow: "-4px 0 12px rgba(0,0,0,0.2)",
          display: "flex",
          flexDirection: "column",
          overflow: "hidden",
        }}
      >
        <SessionPanel
          onClose={() => setSessionPanelOpen(false)}
          currentSessionId={currentSessionId}
          onSelectSession={setCurrentSessionId}
          workspaceRoot={workspaceRoot}
          isActive={isActive}
        />
      </div>
    </>)}
    <NotificationToast />
    <BrowserOverlay />
    </ErrorBoundary>
  );
}