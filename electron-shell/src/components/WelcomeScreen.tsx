/**
 * 欢迎页 — 无项目时显示
 *
 * 功能：
 *  - 打开项目文件夹
 *  - 最近打开过的项目列表（点击重新打开 / 移除）
 *  - 打开设置
 */

import { useState, useCallback, useEffect } from "react";
import {
  getRecentProjects,
  removeRecentProject,
  type RecentProject,
} from "../store/projects";
import ProjectTypeBadge from "./ProjectTypeBadge";
import { useT } from "../i18n";

type Props = {
  onOpenProject: (folderPath: string) => void;
  onCreateProject: () => void;
  onOpenLearn: () => void;
  onOpenLangfuse: () => void;
  onOpenSettings: () => void;
  opening: boolean;
};

export default function WelcomeScreen({ onOpenProject, onCreateProject, onOpenLearn, onOpenLangfuse, onOpenSettings, opening }: Props) {
  const [recentProjects, setRecentProjects] = useState<RecentProject[]>([]);
  const [windowMaximized, setWindowMaximized] = useState(false);
  const t = useT();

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

  const handleClickRecent = useCallback(
    (p: RecentProject) => {
      onOpenProject(p.path);
    },
    [onOpenProject],
  );

  const handleRemoveRecent = useCallback(
    (e: React.MouseEvent, p: RecentProject) => {
      e.stopPropagation();
      removeRecentProject(p.path);
      setRecentProjects(getRecentProjects());
    },
    [],
  );

  return (
    <div className="welcome-screen">
      <div className="welcome-titlebar">
        <div className="welcome-titlebar-drag" />
        <div className="welcome-titlebar-actions">
          <button className="win-ctrl-btn" onClick={() => window.udash.windowMinimize()} title="Minimize">
            <svg width="11" height="11" viewBox="0 0 11 11"><rect x="1" y="5" width="9" height="1" fill="currentColor"/></svg>
          </button>
          <button className="win-ctrl-btn" onClick={() => window.udash.windowMaximize()} title={windowMaximized ? "Restore" : "Maximize"}>
            {windowMaximized ? (
              <svg width="11" height="11" viewBox="0 0 11 11"><rect x="2.5" y="0.5" width="7" height="7" fill="none" stroke="currentColor" strokeWidth="1"/><rect x="0.5" y="2.5" width="7" height="7" fill="var(--bg)" stroke="currentColor" strokeWidth="1"/></svg>
            ) : (
              <svg width="11" height="11" viewBox="0 0 11 11"><rect x="1" y="1" width="9" height="9" fill="none" stroke="currentColor" strokeWidth="1"/></svg>
            )}
          </button>
          <button className="win-ctrl-btn win-close" onClick={() => window.udash.windowClose()} title="Close">
            <svg width="11" height="11" viewBox="0 0 11 11"><line x1="1" y1="1" x2="10" y2="10" stroke="currentColor" strokeWidth="1.2"/><line x1="10" y1="1" x2="1" y2="10" stroke="currentColor" strokeWidth="1.2"/></svg>
          </button>
        </div>
      </div>
      <div className="welcome-card">
        <div className="welcome-logo">CodeDash</div>
        <div className="welcome-subtitle">Agent-powered development environment</div>

        <div className="welcome-actions">
          <button
            className="welcome-btn primary"
            onClick={handleOpenFolder}
            disabled={opening}
          >
            {opening ? "Opening..." : "Open Project"}
          </button>
          <button
            className="welcome-btn primary"
            onClick={onCreateProject}
            disabled={opening}
            style={{ background: "var(--bg-lighter)", border: "1px solid var(--border)", color: "var(--fg)" }}
          >
            Create Project
          </button>
          <button
            className="welcome-btn primary"
            onClick={onOpenLearn}
            disabled={opening}
            style={{ background: "var(--bg-lighter)", border: "1px solid var(--border)", color: "var(--fg)" }}
            title={t("welcome.learnDesc")}
          >
            {t("welcome.learn")}
          </button>
          <button
            className="welcome-btn primary"
            onClick={onOpenLangfuse}
            disabled={opening}
            style={{ background: "var(--bg-lighter)", border: "1px solid var(--border)", color: "var(--fg)" }}
            title={t("welcome.langfuseDesc")}
          >
            {t("welcome.langfuse")}
          </button>
          <button
            className="welcome-btn secondary"
            onClick={onOpenSettings}
          >
            Settings
          </button>
        </div>

        {recentProjects.length > 0 && (
          <div className="welcome-recent">
            <div className="welcome-recent-title">Recent Projects</div>
            <div className="welcome-recent-list">
              {recentProjects.map((p) => (
                <div
                  key={p.path}
                  className="welcome-recent-item"
                  onClick={() => handleClickRecent(p)}
                  title={p.path}
                >
                  <span className="welcome-recent-icon">&#x1F4C1;</span>
                  <span className="welcome-recent-name">{p.name}</span>
                  <ProjectTypeBadge type={p.type} />
                  <span className="welcome-recent-path">{p.path}</span>
                  <button
                    className="welcome-recent-remove"
                    onClick={(e) => handleRemoveRecent(e, p)}
                    title="Remove from list"
                  >
                    &times;
                  </button>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}