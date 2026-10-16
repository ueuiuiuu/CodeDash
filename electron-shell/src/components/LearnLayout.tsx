/**
 * learn 模式三栏布局
 *
 * 左栏：题库 / 收藏 / 文件夹（LearnLeftPanel）
 * 中栏：虚拟文档标签页（EditorPanel + LearnDocHost）或设置 / Diff
 * 右栏：ChatPanel（study 模式对话）
 *
 * 以 CleanLayout 为骨架，区别在于左栏换成 LearnLeftPanel、中栏换成编辑器标签页。
 */

import { useEffect, useState } from "react";
import { Panel, PanelGroup, PanelResizeHandle } from "react-resizable-panels";
import LearnLeftPanel from "./LearnLeftPanel";
import EditorPanel from "./EditorPanel";
import ChatPanel from "./ChatPanel";
import SettingsPanel from "./SettingsPanel";
import DiffPanel from "./DiffPanel";
import SessionPanel from "./SessionPanel";
import CreateProjectDialog from "./CreateProjectDialog";
import RecentProjectsPanel from "./RecentProjectsPanel";
import NotificationToast from "./NotificationToast";
import BrowserOverlay from "./BrowserOverlay";
import ProjectTypeBadge from "./ProjectTypeBadge";
import { ErrorBoundary } from "./ErrorBoundary";
import { editorStore } from "../store/editor";
import { bindLearnBankEvents, learnStore } from "../store/learn";
import { useT } from "../i18n";
import type { ToolDiff } from "../store/agent";
import type { ProjectType } from "../store/projects";

type Props = {
  workspaceRoot: string;
  currentSessionId: string;
  projectType: ProjectType;
  agentStatus: string;
  codeIndexStatus: { phase: string; percent: number; currentFile?: string; model?: { source: string; name: string } } | null;
  windowMaximized: boolean;
  isActive: boolean;
  sessionPanelOpen: boolean;
  browserFollow: boolean;
  navigateBrowserTo: string | null;
  onSelectSession: (id: string) => void;
  onOpenProject: (folderPath: string) => void;
  onRefreshTree: () => void;
  onOpenDiff: (diff: ToolDiff) => void;
  onBrowserNavigate: (url: string) => void;
  onBrowserNavigated: () => void;
  onToggleSessions: () => void;
  onExitProject: () => void;
  /** 进 Langfuse 控制台（全局单例项目） */
  onOpenLangfuse?: () => void;
  onCreateProject: () => void;
  onWindowMinimize: () => void;
  onWindowMaximize: () => void;
  onWindowClose: () => void;
};

export default function LearnLayout(props: Props) {
  const {
    workspaceRoot,
    currentSessionId,
    projectType,
    agentStatus,
    codeIndexStatus,
    windowMaximized,
    isActive,
    sessionPanelOpen,
    browserFollow,
    navigateBrowserTo,
    onSelectSession,
    onOpenProject,
    onRefreshTree,
    onOpenDiff,
    onBrowserNavigate,
    onBrowserNavigated,
    onToggleSessions,
    onOpenLangfuse,
    onExitProject,
    onCreateProject,
    onWindowMinimize,
    onWindowMaximize,
    onWindowClose,
  } = props;

  const t = useT();
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [fileMenuOpen, setFileMenuOpen] = useState(false);
  const [diffPanel, setDiffPanel] = useState<ToolDiff | null>(null);
  const [recentProjectsOpen, setRecentProjectsOpen] = useState(false);
  const [createProjectOpen, setCreateProjectOpen] = useState(false);
  const [pendingChatInput, setPendingChatInput] = useState<string | null>(null);
  const [pendingFullMessage, setPendingFullMessage] = useState<string | null>(null);
  const [pendingAutoSend, setPendingAutoSend] = useState<string | null>(null);

  // 订阅编辑器状态（中间区域标签页需要）
  const [editor, setEditor] = useState({ ...editorStore.state });
  useEffect(() => editorStore.subscribe(() => setEditor({ ...editorStore.state })), []);

  // Agent（study 模式）经 host RPC 写库后主进程会广播，绑定一次让已打开视图刷新
  useEffect(() => {
    bindLearnBankEvents();
  }, []);

  return (
    <ErrorBoundary>
      <div className="app">
        {createProjectOpen && (
          <div style={{ position: "fixed", inset: 0, zIndex: 9999, background: "var(--bg)" }}>
            <CreateProjectDialog
              onCreated={(folderPath) => {
                setCreateProjectOpen(false);
                onOpenProject(folderPath);
              }}
              onCancel={() => setCreateProjectOpen(false)}
            />
          </div>
        )}
        {recentProjectsOpen && (
          <div style={{ position: "fixed", inset: 0, zIndex: 9999, background: "var(--bg)" }}>
            <RecentProjectsPanel
              onOpenProject={(path) => {
                setRecentProjectsOpen(false);
                onOpenProject(path);
              }}
              onClose={() => setRecentProjectsOpen(false)}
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
            </span>
          )}
          <div className="toolbar-index-hint">
            {!codeIndexStatus ? (
              <span className="toolbar-index-text">知识索引: 就绪</span>
            ) : codeIndexStatus.phase === "done" ? (
              <span className="toolbar-index-text" style={{ color: "var(--accent)" }}>
                知识索引: 已完成 ✓
                {codeIndexStatus.model
                  ? ` (${codeIndexStatus.model.source === "local" ? "本地" : "远程"}:${codeIndexStatus.model.name})`
                  : ""}
              </span>
            ) : (
              <>
                <span className="dot-pulse" />
                <span className="toolbar-index-text">
                  {codeIndexStatus.phase === "scanning" && "扫描中..."}
                  {codeIndexStatus.phase === "chunking" && "分块中..."}
                  {codeIndexStatus.phase === "embedding" && `向量化 ${codeIndexStatus.percent}%`}
                  {codeIndexStatus.phase === "storing" && "写入索引..."}
                </span>
              </>
            )}
          </div>
          <div className="toolbar-actions">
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
                    className="tb-menu-item"
                    onClick={() => {
                      setFileMenuOpen(false);
                      setRecentProjectsOpen(true);
                    }}
                  >
                    最近的项目
                  </button>
                  <button
                    className="tb-menu-item"
                    onClick={() => {
                      setFileMenuOpen(false);
                      setCreateProjectOpen(true);
                    }}
                  >
                    新建项目
                  </button>
                  <button
                    className="tb-menu-item"
                    onClick={() => {
                      setFileMenuOpen(false);
                      onExitProject();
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
                setSettingsOpen((v) => !v);
                if (sessionPanelOpen) onToggleSessions();
              }}
              title="LLM settings"
            >
              Settings
            </button>
            <button
              className={`tb-btn ${sessionPanelOpen ? "active" : ""}`}
              onClick={() => {
                onToggleSessions();
                if (settingsOpen) setSettingsOpen(false);
              }}
              title="Sessions"
            >
              Sessions
            </button>
            {onOpenLangfuse ? (
              <button className="tb-btn" onClick={onOpenLangfuse} title="打开 Langfuse 控制台">
                Langfuse
              </button>
            ) : null}
            <span className="win-ctrl-sep" />
            <button className="win-ctrl-btn" onClick={onWindowMinimize} title="Minimize">
              <svg width="11" height="11" viewBox="0 0 11 11">
                <rect x="1" y="5" width="9" height="1" fill="currentColor" />
              </svg>
            </button>
            <button className="win-ctrl-btn" onClick={onWindowMaximize} title={windowMaximized ? "Restore" : "Maximize"}>
              {windowMaximized ? (
                <svg width="11" height="11" viewBox="0 0 11 11">
                  <rect x="2.5" y="0.5" width="7" height="7" fill="none" stroke="currentColor" strokeWidth="1" />
                  <rect x="0.5" y="2.5" width="7" height="7" fill="var(--bg-light)" stroke="currentColor" strokeWidth="1" />
                </svg>
              ) : (
                <svg width="11" height="11" viewBox="0 0 11 11">
                  <rect x="1" y="1" width="9" height="9" fill="none" stroke="currentColor" strokeWidth="1" />
                </svg>
              )}
            </button>
            <button className="win-ctrl-btn win-close" onClick={onWindowClose} title="Close">
              <svg width="11" height="11" viewBox="0 0 11 11">
                <line x1="1" y1="1" x2="10" y2="10" stroke="currentColor" strokeWidth="1.2" />
                <line x1="10" y1="1" x2="1" y2="10" stroke="currentColor" strokeWidth="1.2" />
              </svg>
            </button>
          </div>
        </div>

        {/* 三栏布局 */}
        <div className="main-area">
          <PanelGroup direction="horizontal">
            <Panel defaultSize={18} minSize={12} maxSize={32}>
              <LearnLeftPanel />
            </Panel>
            <PanelResizeHandle className="resize-handle" />

            <Panel defaultSize={50} minSize={25}>
              {diffPanel ? (
                <DiffPanel diff={diffPanel} onClose={() => setDiffPanel(null)} />
              ) : settingsOpen ? (
                <SettingsPanel onClose={() => setSettingsOpen(false)} projectType={projectType} />
              ) : (
                <div className="center-col">
                  <EditorPanel
                    openFiles={editor.openFiles}
                    activeFile={editor.activeFile}
                    fileContents={editor.fileContents}
                    tabTitles={editor.tabTitles}
                    onSelectTab={(f) => editorStore.setActiveFile(f)}
                    onCloseTab={(f) => editorStore.closeFile(f)}
                    onAddToChat={(display, full) => {
                      setPendingChatInput(display);
                      setPendingFullMessage(full);
                    }}
                    onEditWithAgent={(text) => setPendingAutoSend(text)}
                    navigateBrowserTo={navigateBrowserTo}
                    onBrowserNavigated={onBrowserNavigated}
                  />
                </div>
              )}
            </Panel>
            <PanelResizeHandle className="resize-handle" />

            <Panel defaultSize={32} minSize={20}>
              <ErrorBoundary>
                <ChatPanel
                  key={workspaceRoot}
                  currentSessionId={currentSessionId}
                  workspaceRoot={workspaceRoot}
                  defaultMode="study"
                  onRefreshTree={() => {
                    onRefreshTree();
                    // Agent 可能刚写了资料文件（相对路径会落在 <root>/files），刷新左栏文件树
                    learnStore.notifyFilesChanged();
                  }}
                  onOpenDiff={onOpenDiff}
                  onBrowserNavigate={onBrowserNavigate}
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

      {sessionPanelOpen && (
        <>
          <div
            style={{ position: "fixed", inset: 0, zIndex: 999, background: "rgba(0,0,0,0.3)" }}
            onClick={onToggleSessions}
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
              onClose={onToggleSessions}
              currentSessionId={currentSessionId}
              onSelectSession={onSelectSession}
              workspaceRoot={workspaceRoot}
              isActive={isActive}
            />
          </div>
        </>
      )}

      <NotificationToast />
      <BrowserOverlay />
    </ErrorBoundary>
  );
}
