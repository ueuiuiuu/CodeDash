import { useState, useCallback, useEffect } from "react";
import { Panel, PanelGroup, PanelResizeHandle } from "react-resizable-panels";
import FileTree from "./components/FileTree";
import EditorPanel from "./components/EditorPanel";
import ChatPanel from "./components/ChatPanel";
import TerminalPanel from "./components/TerminalPanel";
import SessionPanel from "./components/SessionPanel";
import SettingsPanel from "./components/SettingsPanel";
import WelcomeScreen from "./components/WelcomeScreen";
import { agent } from "./store/agent";
import { editorStore, type EditorState } from "./store/editor";
import {
  getLastProject,
  setLastProject,
  addRecentProject,
} from "./store/projects";

const STORAGE_KEY = "udash_settings";

export default function App() {
  const [editor, setEditor] = useState<Readonly<EditorState>>(editorStore.state);
  const [sessionPanelOpen, setSessionPanelOpen] = useState(false);
  const [terminalOpen, setTerminalOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [agentStatus, setAgentStatus] = useState<string>("connecting");
  const [workspaceRoot, setWorkspaceRoot] = useState<string>("");
  const [currentSessionId, setCurrentSessionId] = useState<string>("default");
  const [initializing, setInitializing] = useState(true);   // 启动时检查上次项目
  const [openingProject, setOpeningProject] = useState(false); // 正在打开项目

  useEffect(() => {
    return editorStore.subscribe(() => setEditor({ ...editorStore.state }));
  }, []);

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

  // 共享的项目打开逻辑
  async function openProject(folderPath: string) {
    setOpeningProject(true);
    try {
      setWorkspaceRoot(folderPath);
      editorStore.setWorkspaceRoot(folderPath);
      agent.setWorkspace(folderPath);

      // 扫描目录
      const tree = await window.udash.scanDir(folderPath);
      editorStore.setFileTree(tree);

      // 持久化
      addRecentProject(folderPath);
      setLastProject(folderPath);
    } catch {
      // 打开失败：清理工作区，回退到欢迎页
      setWorkspaceRoot("");
      editorStore.setWorkspaceRoot("");
    } finally {
      setOpeningProject(false);
    }
  }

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
    return <div className="app" />;
  }

  // 无项目：显示欢迎页
  if (!workspaceRoot) {
    return (
      <div className="app">
        {settingsOpen ? (
          <SettingsPanel onClose={() => setSettingsOpen(false)} />
        ) : (
          <WelcomeScreen
            onOpenProject={handleOpenProject}
            onOpenSettings={() => setSettingsOpen(true)}
            opening={openingProject}
          />
        )}
      </div>
    );
  }

  return (
    <div className="app">
      {/* 顶栏 */}
      <div className="toolbar">
        <span className="toolbar-title">UDash</span>
        <span className="toolbar-status">Agent: {agentStatus}</span>
        {workspaceRoot && (
          <span className="toolbar-path">{workspaceRoot}</span>
        )}
        <div className="toolbar-actions">
          <button className="tb-btn" onClick={handleOpenFolder} title="Open project folder">
            Open Folder
          </button>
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
            className={`tb-btn ${terminalOpen ? "active" : ""}`}
            onClick={() => setTerminalOpen(!terminalOpen)}
            title="终端"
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
            />
          </Panel>
          <PanelResizeHandle className="resize-handle" />

          {/* 中间: 编辑器 / Session / 设置 */}
          <Panel defaultSize={50} minSize={25}>
            {sessionPanelOpen ? (
              <SessionPanel
                onClose={() => setSessionPanelOpen(false)}
                currentSessionId={currentSessionId}
                onSelectSession={setCurrentSessionId}
                workspaceRoot={workspaceRoot}
              />
            ) : settingsOpen ? (
              <SettingsPanel onClose={() => setSettingsOpen(false)} />
            ) : (
              <div className="center-col">
                <PanelGroup direction="vertical">
                  <Panel defaultSize={terminalOpen ? 65 : 100} minSize={30}>
                    <EditorPanel
                      openFiles={editor.openFiles}
                      activeFile={editor.activeFile}
                      fileContents={editor.fileContents}
                      onSelectTab={(f) => editorStore.setActiveFile(f)}
                      onCloseTab={(f) => editorStore.closeFile(f)}
                    />
                  </Panel>
                  {terminalOpen && (
                    <>
                      <PanelResizeHandle className="resize-handle-h" />
                      <Panel defaultSize={35} minSize={15}>
                        <TerminalPanel workspaceRoot={workspaceRoot} />
                      </Panel>
                    </>
                  )}
                </PanelGroup>
              </div>
            )}
          </Panel>
          <PanelResizeHandle className="resize-handle" />

          {/* 右侧: 聊天 */}
          <Panel defaultSize={32} minSize={20}>
            <ChatPanel currentSessionId={currentSessionId} onRefreshTree={handleRefreshTree} />
          </Panel>
        </PanelGroup>
      </div>
    </div>
  );
}