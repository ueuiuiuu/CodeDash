import { useT } from "../i18n";
﻿import { type ReactNode } from "react";
import { Panel, PanelGroup, PanelResizeHandle } from "react-resizable-panels";
import CleanLeftPanel from "./CleanLeftPanel";
import CleanRightPanel from "./CleanRightPanel";
import ChatPanel from "./ChatPanel";
import SettingsPanel from "./SettingsPanel";
import AutoPanel from "./AutoPanel";
import SessionPanel from "./SessionPanel";
import { ErrorBoundary } from "./ErrorBoundary";
import type { ToolDiff } from "../store/agent";

type CleanCenterView = "chat" | "settings" | "skills" | "automation" | "plugins";

type FileViewState = {
  path: string;
  content: string;
} | null;

type Props = {
  workspaceRoot: string;
  currentSessionId: string;
  projectType: string;
  agentStatus: string;
  codeIndexStatus: { phase: string; percent: number; currentFile?: string; model?: { source: string; name: string } } | null;
  windowMaximized: boolean;
  isActive: boolean;
  sessionPanelOpen: boolean;
  settingsOpen: boolean;
  fileMenuOpen: boolean;
  recentProjectsOpen: boolean;
  centerView: CleanCenterView;
  rightOpen: boolean;
  viewFile: FileViewState;
  fileTree?: any[];
  pendingChatInput: string | null;
  pendingFullMessage: string | null;
  pendingAutoSend: string | null;
  onSelectSession: (id: string) => void;
  onOpenProject: (folderPath: string) => void;
  onNewChat: () => void;
  onSkills: () => void;
  onAutomation: () => void;
  onCloseAutomation: () => void;
  onSettings: () => void;
  onCloseSettings: () => void;
  onCloseRight: () => void;
  onOpenRight: () => void;
  onRefreshTree: () => void;
  onSelectFile?: (filePath: string) => void;
  onOpenDiff: (diff: ToolDiff) => void;
  onClearPending: () => void;
  onClearFullMessage: () => void;
  onClearAutoSend: () => void;
  onBrowserNavigate?: (url: string) => void;
  browserFollow?: boolean;
  onOpenFolder: () => void;
  onExitProject: () => void;
  onToggleFileMenu: () => void;
  onToggleSessions: () => void;
  onToggleSettings: () => void;
  onToggleRecentProjects: () => void;
  /** 进 Langfuse 控制台（全局单例项目） */
  onOpenLangfuse?: () => void;
  onCreateProject: () => void;
  onWindowMinimize: () => void;
  onWindowMaximize: () => void;
  onWindowClose: () => void;
};

export default function CleanLayout(props: Props) {
  const t = useT();
  const {
    workspaceRoot,
    currentSessionId,
    projectType,
    agentStatus,
    codeIndexStatus,
    windowMaximized,
    isActive,
    sessionPanelOpen,
    fileMenuOpen,
    centerView,
    rightOpen,
    viewFile,
    fileTree,
    pendingChatInput,
    pendingFullMessage,
    pendingAutoSend,
    onSelectSession,
    onOpenProject,
    onNewChat,
    onSkills,
    onAutomation,
    onCloseAutomation,
    onSettings,
    onCloseSettings,
    onCloseRight,
    onOpenRight,
    onRefreshTree,
    onSelectFile,
    onOpenDiff,
    onClearPending,
    onClearFullMessage,
    onClearAutoSend,
    onOpenFolder,
    onExitProject,
    onToggleSessions,
    onToggleFileMenu,
    onToggleRecentProjects,
    onOpenLangfuse,
    onToggleSettings,
    onCreateProject,
    onWindowMinimize,
    onWindowMaximize,
    onWindowClose,
  } = props;

  return (
    <ErrorBoundary>
      <div className="app">
        {/* 顶栏 */}
        <div className="toolbar">
          <img className="toolbar-logo" src="/icon-codedash.svg" alt="CodeDash" />
          <span className="toolbar-status">Agent: {agentStatus}</span>
          {workspaceRoot && (
            <span className="toolbar-path">
              {workspaceRoot.split(/[/\\]/).pop()}
              <span className="project-type-badge clean" style={{ marginLeft: 6 }}>Clean</span>
              <span style={{ fontSize: 10, opacity: 0.5, marginLeft: 8 }}>{workspaceRoot}</span>
            </span>
          )}
          {/* CodeSearch 索引状态 */}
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
              <button className="tb-btn" onClick={onToggleFileMenu} title="File">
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
                    onClick={() => { onToggleFileMenu(); onToggleRecentProjects(); }}
                    style={{
                      display: "block", width: "100%", textAlign: "left",
                      background: "none", border: "none",
                      borderBottom: "1px solid var(--border)",
                      color: "var(--fg)", padding: "7px 14px", fontSize: 12,
                      cursor: "pointer", fontFamily: "inherit",
                    }}
                  >
                    最近的项目
                  </button>
                  <button
                    onClick={() => { onCreateProject(); }}
                    style={{
                      display: "block", width: "100%", textAlign: "left",
                      background: "none", border: "none",
                      borderBottom: "1px solid var(--border)",
                      color: "var(--fg)", padding: "7px 14px", fontSize: 12,
                      cursor: "pointer", fontFamily: "inherit",
                    }}
                  >
                    新建项目
                  </button>
                  <button
                    onClick={() => { onToggleFileMenu(); onOpenFolder(); }}
                    style={{
                      display: "block", width: "100%", textAlign: "left",
                      background: "none", border: "none",
                      borderBottom: "1px solid var(--border)",
                      color: "var(--fg)", padding: "7px 14px", fontSize: 12,
                      cursor: "pointer", fontFamily: "inherit",
                    }}
                  >
                    打开项目
                  </button>
                  <button
                    onClick={() => { onToggleFileMenu(); onExitProject(); }}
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
            <button className="tb-btn" onClick={onToggleSettings} title="LLM settings">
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
            className={`tb-btn ${rightOpen ? "active" : ""}`}
            onClick={() => rightOpen ? onCloseRight() : onOpenRight()}
            title={rightOpen ? "关闭右侧面板" : "打开右侧面板"}
          >
            面板
          </button>
          {onOpenLangfuse ? (
            <button className="tb-btn" onClick={onOpenLangfuse} title="打开 Langfuse 控制台">
              Langfuse
            </button>
          ) : null}
          <span className="win-ctrl-sep" />
            <button className="win-ctrl-btn" onClick={onWindowMinimize} title="Minimize">
              <svg width="11" height="11" viewBox="0 0 11 11"><rect x="1" y="5" width="9" height="1" fill="currentColor"/></svg>
            </button>
            <button className="win-ctrl-btn" onClick={onWindowMaximize} title={windowMaximized ? "Restore" : "Maximize"}>
              {windowMaximized ? (
                <svg width="11" height="11" viewBox="0 0 11 11"><rect x="2.5" y="0.5" width="7" height="7" fill="none" stroke="currentColor" strokeWidth="1"/><rect x="0.5" y="2.5" width="7" height="7" fill="var(--bg-light)" stroke="currentColor" strokeWidth="1"/></svg>
              ) : (
                <svg width="11" height="11" viewBox="0 0 11 11"><rect x="1" y="1" width="9" height="9" fill="none" stroke="currentColor" strokeWidth="1"/></svg>
              )}
            </button>
            <button className="win-ctrl-btn win-close" onClick={onWindowClose} title="Close">
              <svg width="11" height="11" viewBox="0 0 11 11"><line x1="1" y1="1" x2="10" y2="10" stroke="currentColor" strokeWidth="1.2"/><line x1="10" y1="1" x2="1" y2="10" stroke="currentColor" strokeWidth="1.2"/></svg>
            </button>
          </div>
        </div>

        {/* 三栏布局 */}
        <div className="main-area">
          <PanelGroup direction="horizontal">
            {/* 左栏: 导航 */}
            <Panel defaultSize={20} minSize={15} maxSize={30}>
              <CleanLeftPanel
                workspaceRoot={workspaceRoot}
                currentSessionId={currentSessionId}
                onSelectSession={onSelectSession}
                onOpenProject={onOpenProject}
                onNewChat={onNewChat}
                onSkills={onSkills}
                onAutomation={onAutomation}
                onSettings={onSettings}
                isActive={isActive}
              />
            </Panel>
            <PanelResizeHandle className="resize-handle" />

            {/* 中栏: 聊天 / 设置 */}
            <Panel defaultSize={rightOpen ? 48 : 80} minSize={30}>
              {centerView === "settings" || centerView === "skills" || centerView === "plugins" ? (
                <ErrorBoundary><SettingsPanel onClose={onCloseSettings} /></ErrorBoundary>
              ) : centerView === "automation" ? (
                <ErrorBoundary><AutoPanel workspaceRoot={workspaceRoot} currentSessionId={currentSessionId} onClose={onCloseAutomation} /></ErrorBoundary>
              ) : (
                <ErrorBoundary>
                  <ChatPanel
                    key={props.workspaceRoot}
                    currentSessionId={props.currentSessionId}
                    workspaceRoot={props.workspaceRoot}
                    onSelectSession={props.onSelectSession}
                    onRefreshTree={props.onRefreshTree}
                    onOpenDiff={props.onOpenDiff}
                    onBrowserNavigate={props.onBrowserNavigate}
                    browserFollow={props.browserFollow}
                    pendingInput={props.pendingChatInput}
                    onClearPending={props.onClearPending}
                    pendingFullMessage={props.pendingFullMessage}
                    onClearFullMessage={props.onClearFullMessage}
                    pendingAutoSend={props.pendingAutoSend}
                    onClearAutoSend={props.onClearAutoSend}
                  />
                </ErrorBoundary>
              )}
            </Panel>

            {/* 右栏: 文件/浏览器/定时任务 */}
            {rightOpen ? (
              <>
                <PanelResizeHandle className="resize-handle" />
                <Panel defaultSize={32} minSize={20}>
                  <CleanRightPanel
                    workspaceRoot={workspaceRoot}
                    viewFile={viewFile}
                    onClose={onCloseRight}
                    fileTree={fileTree}
                    onSelectFile={onSelectFile}
                    onRefreshTree={onRefreshTree}
                  />
                </Panel>
              </>
            ) : null}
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
        onClick={onToggleSettings}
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
    </>)}
    </ErrorBoundary>
  );
}
