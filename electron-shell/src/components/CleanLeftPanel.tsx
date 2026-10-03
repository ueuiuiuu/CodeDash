import { useT } from "../i18n";
import { useState, useEffect, useCallback, useRef, useMemo } from "react";
import { agent } from "../store/agent";
import ProjectTypeBadge from "./ProjectTypeBadge";
import { getRecentProjects, removeRecentProject, type RecentProject } from "../store/projects";

type SessionItem = {
  id: string;
  state: string;
  workspaceRoot?: string;
  title?: string;
  compressionMode?: string;
  createdAt: number;
};

type Props = {
  workspaceRoot: string;
  currentSessionId: string;
  onSelectSession: (sessionId: string) => void;
  onOpenProject: (folderPath: string) => void;
  onNewChat: () => void;
  onSkills: () => void;
  onAutomation: () => void;
  onSettings: () => void;
  isActive: boolean;
};

function timeLabel(ts: number): string {
  const d = new Date(ts);
  const now = new Date();
  const diff = now.getTime() - d.getTime();
  if (diff < 60_000) return "刚刚";
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)}m前`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)}h前`;
  return d.toLocaleDateString();
}

function nextUntitledNumber(sessions: SessionItem[]): number {
  let max = 0;
  for (const s of sessions) {
    const m = (s.title || "").match(/^Untitled(\d+)$/);
    if (m) {
      const n = parseInt(m[1], 10);
      if (n > max) max = n;
    }
  }
  return max + 1;
}

export default function CleanLeftPanel({
  workspaceRoot,
  currentSessionId,
  onSelectSession,
  onOpenProject,
  onNewChat,
  onSkills,
  onAutomation,
  onSettings,
  isActive,
}: Props) {
  const [projects, setProjects] = useState<RecentProject[]>([]);
  const [sessions, setSessions] = useState<SessionItem[]>([]);
  const t = useT();
  const [loading, setLoading] = useState(false);
  const [pinned, setPinned] = useState<Set<string>>(new Set());

  // 行内编辑
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editValue, setEditValue] = useState("");
  const editInputRef = useRef<HTMLInputElement>(null);

  // 菜单
  const [menuId, setMenuId] = useState<string | null>(null);
  const [summarizing, setSummarizing] = useState<Set<string>>(new Set());

  // 有链任务的会话（自动化触发的待执行会话）
  const [chainPendingSet, setChainPendingSet] = useState<Set<string>>(new Set());
  // 正在运行的会话（用于转圈指示器）
  const [activeSessionIds, setActiveSessionIds] = useState<Set<string>>(new Set());

  const [dividerY, setDividerY] = useState(50); // 百分比, 上方项目区高度
  const dividerRef = useRef<HTMLDivElement>(null);
  const draggingRef = useRef(false);

  const sessionListRef = useRef<HTMLDivElement>(null);
  const sessionScrollTopRef = useRef(0);

  // 加载最近项目
  useEffect(() => {
    setProjects(getRecentProjects());
  }, [workspaceRoot]);

  // 轮询活跃 session 状态（用于转圈指示器）
  useEffect(() => {
    const interval = setInterval(async () => {
      try {
        const active = new Set<string>();
        for (const s of sessions) {
          const r = await agent.request("session/active", { sessionId: s.id }) as any;
          if (r?.active) active.add(s.id);
        }
        setActiveSessionIds(active);
      } catch {}
    }, 2000);
    return () => clearInterval(interval);
  }, [sessions]);

  // 加载会话列表（保持滚动位置）
  const loadSessions = useCallback(async () => {
    // 保存当前滚动位置
    if (sessionListRef.current) {
      sessionScrollTopRef.current = sessionListRef.current.scrollTop;
    }
    try {
      const result = await agent.listSessions(workspaceRoot || undefined);
      const all = result.sessions ?? [];
      setSessions(all);

      // 检查哪些会话有未完成的链任务
      const pending = new Set<string>();
      await Promise.all(
        all.map(async (s: SessionItem) => {
          try {
            const cs = (await agent.request("chain/status", {
              sessionId: s.id,
            })) as { chain?: { tasks?: Array<{ status: string }> } };
            const tasks = cs?.chain?.tasks ?? [];
            if (tasks.some((t) => t.status === "pending" || t.status === "in_progress")) {
              pending.add(s.id);
            }
          } catch {
            // ignore
          }
        }),
      );
      setChainPendingSet(pending);
    } catch {
      // agent-core 未就绪
    }
  }, [workspaceRoot]);

  useEffect(() => {
    loadSessions();
  }, [loadSessions]);

  // 会话列表数据刷新后恢复滚动位置
  useEffect(() => {
    if (sessionListRef.current && sessionScrollTopRef.current > 0) {
      sessionListRef.current.scrollTop = sessionScrollTopRef.current;
    }
  }, [sessions]);

  // 初始加载时自动选中第一个会话（解决默认空对话问题）
  useEffect(() => {
    if (sessions.length > 0 && currentSessionId && !sessions.find(s => s.id === currentSessionId)) {
      onSelectSession(sessions[0].id);
    }
  }, [sessions, currentSessionId, onSelectSession]);

  // 监听自动化任务执行通知，刷新会话列表
  const [autoError, setAutoError] = useState<string | null>(null);
  useEffect(() => {
    const unsub = agent.onNotification("automation/task-due", (event: any) => {
      loadSessions();
      if (event?.type === "automation_started" && event?.sessionId) {
        onSelectSession(event.sessionId);
        onNewChat();
      }
      if (event?.type === "automation_failed") {
        setAutoError(`${event?.taskName ?? "任务"}: ${event?.error ?? "未知错误"}`);
      }
      if (event?.type === "automation_completed") {
        setAutoError(null);
      }
    });
    // 也监听 chain_done 确保链执行完后刷新状态
    const unsubChain = agent.onChainDone(() => {
      loadSessions();
    });
    return () => { unsub(); unsubChain(); };
  }, [loadSessions, onSelectSession, onNewChat]);

  // 排序：置顶优先
  const sortedSessions = useMemo(() => {
    return [...sessions].sort((a, b) => {
      const aPinned = pinned.has(a.id);
      const bPinned = pinned.has(b.id);
      if (aPinned && !bPinned) return -1;
      if (!aPinned && bPinned) return 1;
      return b.createdAt - a.createdAt;
    });
  }, [sessions, pinned]);

  const handleCreateSession = async () => {
    setLoading(true);
    try {
      const result = await agent.createSession(workspaceRoot, "async");
      if (result.sessionId) {
        const allSessions = await agent.listSessions(workspaceRoot || undefined);
        const untitledN = nextUntitledNumber(allSessions.sessions ?? []);
        agent.request("session/title", { sessionId: result.sessionId, title: `Untitled${untitledN}` }).catch(() => {});
        await loadSessions();
        onSelectSession(result.sessionId);
        onNewChat();
      }
    } catch (e) {
      console.error("create session failed", e);
    } finally {
      setLoading(false);
    }
  };

  const handleDeleteSession = async (sessionId: string, e: React.MouseEvent) => {
    e.stopPropagation();
    setMenuId(null);
    try {
      await agent.deleteSession(sessionId);
      const remaining = sessions.filter((s) => s.id !== sessionId);
      if (sessionId === currentSessionId) {
        if (remaining.length > 0) {
          // 前端切换 + 后端同步切换
          onSelectSession(remaining[0].id);
          agent.switchSession(remaining[0].id).catch(() => {});
        } else {
          // 所有会话都删完了，自动创建新会话
          await handleCreateSession();
          return;
        }
      }
      await loadSessions();
    } catch (e) {
      console.error("delete failed", e);
    }
  };

  const handleSummarize = async (sessionId: string) => {
    setMenuId(null);
    setSummarizing((prev) => new Set(prev).add(sessionId));
    try {
      await agent.generateSessionTitle(sessionId);
      await loadSessions();
    } catch (e) {
      console.error("summarize failed", e);
    } finally {
      setSummarizing((prev) => {
        const next = new Set(prev);
        next.delete(sessionId);
        return next;
      });
    }
  };

  const startRename = (s: SessionItem) => {
    setMenuId(null);
    setEditingId(s.id);
    setEditValue(s.title || "");
    setTimeout(() => editInputRef.current?.focus(), 0);
  };

  const handlePin = (sessionId: string) => {
    setMenuId(null);
    setPinned((prev) => {
      const next = new Set(prev);
      if (next.has(sessionId)) {
        next.delete(sessionId);
      } else {
        next.add(sessionId);
      }
      return next;
    });
  };

  const confirmRename = async () => {
    if (!editingId) return;
    const newTitle = editValue.trim();
    try {
      await agent.request("session/title", { sessionId: editingId, title: newTitle || "Untitled" });
      await loadSessions();
    } catch {
      // ignore
    }
    setEditingId(null);
  };

  const cancelRename = () => {
    setEditingId(null);
  };

  // 分割线拖拽
  const handleDividerMouseDown = (e: React.MouseEvent) => {
    e.preventDefault();
    draggingRef.current = true;
    const container = dividerRef.current?.parentElement;
    if (!container) return;

    const onMove = (ev: MouseEvent) => {
      if (!draggingRef.current) return;
      const rect = container.getBoundingClientRect();
      const y = ev.clientY - rect.top;
      const pct = Math.max(20, Math.min(80, (y / rect.height) * 100));
      setDividerY(pct);
    };

    const onUp = () => {
      draggingRef.current = false;
      document.removeEventListener("mousemove", onMove);
      document.removeEventListener("mouseup", onUp);
    };

    document.addEventListener("mousemove", onMove);
    document.addEventListener("mouseup", onUp);
  };

  // ESC 关闭
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (menuId) setMenuId(null);
        else if (editingId) cancelRename();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [editingId, menuId]);

  // 点击外部关闭菜单
  useEffect(() => {
    if (!menuId) return;
    const handler = (e: MouseEvent) => {
      const target = e.target as HTMLElement;
      if (!target.closest(".clean-session-menu")) {
        setMenuId(null);
      }
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, [menuId]);

  const handleRemoveProject = (e: React.MouseEvent, p: RecentProject) => {
    e.stopPropagation();
    removeRecentProject(p.path);
    setProjects(getRecentProjects());
  };

  const handleOpenProject = useCallback(async (e: React.MouseEvent, p: RecentProject) => {
    e.stopPropagation();
      if (p.path === workspaceRoot) return; // 已经是当前项目
      try {
      await onOpenProject(p.path);
    } catch (err) {
      console.error("打开项目失败:", err);
    }
  }, [workspaceRoot, onOpenProject]);

  return (
    <div className="clean-left-panel">
      {/* 自动化错误提示*/}
      {autoError && (
        <div
          style={{
            margin: "4px 8px",
            padding: "6px 10px",
            borderRadius: 6,
            background: "rgba(255, 80, 80, 0.12)",
            border: "1px solid rgba(255, 80, 80, 0.3)",
            color: "#ff6b6b",
            fontSize: 11,
            lineHeight: 1.4,
            display: "flex",
            alignItems: "flex-start",
            gap: 6,
          }}
        >
          <span style={{ flexShrink: 0 }}>⚠</span>
          <span style={{ flex: 1, wordBreak: "break-all" }}>{autoError}</span>
          <button
            onClick={() => setAutoError(null)}
            style={{
              background: "none", border: "none", color: "#ff6b6b",
              fontSize: 14, cursor: "pointer", padding: 0, lineHeight: 1,
              flexShrink: 0,
            }}
          >
            ×
          </button>
        </div>
      )}
      {/* 顶部导航按钮 */}
      <div className="clean-left-nav">
        <button
          className="clean-nav-btn"
          onClick={handleCreateSession}
          disabled={loading}
        >
          <span className="clean-nav-icon">+</span>
          <span>{loading ? t("clean.creating") : t("clean.newChat")}</span>
        </button>
        <button className="clean-nav-btn" onClick={onSkills}>
          <span className="clean-nav-icon">⚡</span>
          <span>{t("clean.skills")}</span>
        </button>
        <button className="clean-nav-btn" onClick={onAutomation}>
          <span className="clean-nav-icon">⏱</span>
          <span>{t("clean.automation")}</span>
        </button>
      </div>

      {/* 分割线上方：项目列表 */}
      <div
        className="clean-left-projects"
        style={{ height: `${dividerY}%`, minHeight: 0 }}
      >
        <div className="clean-section-label">{t("clean.projects")}</div>
        <div className="clean-project-list">
          {projects.length === 0 ? (
            <div className="clean-empty-hint">{t("clean.noRecentProjects")}</div>
          ) : (
            projects.map((p) => (
              <div
                key={p.path}
                className={`clean-project-item${p.path === workspaceRoot ? " active" : ""}`}
                onClick={(e) => handleOpenProject(e, p)}
                title={p.path}
              >
                <span className="clean-project-icon">📁</span>
                <div className="clean-project-info">
                  <div className="clean-project-name">
                    {p.name}
                    <ProjectTypeBadge type={p.type} />
                  </div>
                  <div className="clean-project-path">{p.path}</div>
                </div>
                <button
                  className="clean-project-remove"
                  onClick={(e) => handleRemoveProject(e, p)}
                  title="从列表中移除"
                >
                  ×
                </button>
              </div>
            ))
          )}
        </div>
      </div>

      {/* 可拖拽分割线 */}
      <div
        ref={dividerRef}
        className="clean-divider"
        onMouseDown={handleDividerMouseDown}
      >
        <div className="clean-divider-line" />
      </div>

      {/* 分割线下方：会话列表 */}
      <div
        className="clean-left-sessions"
        style={{ height: `${100 - dividerY}%`, minHeight: 0 }}
      >
        <div className="clean-section-label">{t("clean.sessions")}</div>
        <div className="clean-session-list" ref={sessionListRef}>
          {sortedSessions.length === 0 ? (
            <div className="clean-empty-hint">{t("clean.noSessions")}</div>
          ) : (
            sortedSessions.map((s) => (
              <div
                key={s.id}
                className="clean-session-item"
                style={{
                  borderColor: s.id === currentSessionId ? "var(--accent)" : "transparent",
                  background: s.id === currentSessionId ? "var(--accent-alpha)" : "transparent",
                }}
               onClick={() => {
                 console.log("[CLP] session onClick", { id: s.id, currentSessionId, title: s.title });
                 if (s.id !== currentSessionId) onSelectSession(s.id);
                 if (s.id !== currentSessionId) agent.switchSession(s.id).catch(() => {});
               }}
              >
                <span
                  className={`clean-session-dot${chainPendingSet.has(s.id) ? " chain-pending" : ""}${activeSessionIds.has(s.id) ? " active-spin" : ""}`}
                  style={{
                    background: activeSessionIds.has(s.id)
                      ? "transparent"
                      : chainPendingSet.has(s.id)
                        ? "#4080ff"
                        : s.id === currentSessionId
                          ? "var(--accent)"
                          : "var(--fg-dim)",
                    borderColor: activeSessionIds.has(s.id)
                      ? "var(--accent)"
                      : "transparent",
                  }}
                />
                <div className="clean-session-info">
                  {editingId === s.id ? (
                    <div className="clean-session-edit-row">
                      <input
                        ref={editInputRef}
                        value={editValue}
                        onChange={(e) => setEditValue(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") confirmRename();
                          if (e.key === "Escape") { cancelRename(); e.stopPropagation(); }
                        }}
                        onClick={(e) => e.stopPropagation()}
                        className="clean-session-edit-input"
                      />
                      <button
                        onClick={(e) => { e.stopPropagation(); confirmRename(); }}
                        className="clean-session-edit-confirm"
                      >
                        确认
                      </button>
                      <button
                        onClick={(e) => { e.stopPropagation(); cancelRename(); }}
                        className="clean-session-edit-cancel"
                      >
                        取消
                      </button>
                    </div>
                  ) : (
                    <>
                      <div className="clean-session-title">
                        {pinned.has(s.id) && (
                          <span className="clean-session-pin" title={t("clean.pinned")}>📌</span>
                        )}
                        {s.title || "Untitled"}
                      </div>
                      <div className="clean-session-meta">
                        {timeLabel(s.createdAt)}
                        {s.compressionMode && (
                          <span className="clean-session-mode">
                            {s.compressionMode === "sync" ? "同步" : s.compressionMode === "manual" ? "手动" : "异步"}
                          </span>
                        )}
                      </div>
                    </>
                  )}
                </div>

                {/* 菜单按钮 */}
                <div style={{ position: "relative", flexShrink: 0 }}>
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      setMenuId(menuId === s.id ? null : s.id);
                    }}
                    className="clean-session-menu-btn"
                    title="操作"
                  >
                    ···
                  </button>
                  {menuId === s.id && (
                    <div className="clean-session-menu">
                      <button
                        onClick={(e) => { e.stopPropagation(); handleSummarize(s.id); }}
                        disabled={summarizing.has(s.id)}
                        className="clean-session-menu-item"
                      >
                        {summarizing.has(s.id) ? "..." : "AI 摘要"}
                      </button>
                      <button
                        onClick={(e) => { e.stopPropagation(); handlePin(s.id); }}
                        className="clean-session-menu-item"
                      >
                        {pinned.has(s.id) ? "取消置顶" : "置顶"}
                      </button>
                      <button
                        onClick={(e) => { e.stopPropagation(); startRename(s); }}
                        className="clean-session-menu-item"
                      >
                        重命名                      </button>
                    </div>
                  )}
                </div>

                {/* 删除按钮 */}
                <button
                  className="clean-session-delete"
                  onClick={(e) => handleDeleteSession(s.id, e)}
                  title="删除"
                  style={{
                    visibility: s.id === currentSessionId && sessions.length <= 1 ? "hidden" : "visible",
                  }}
                >
                  ×
                </button>
              </div>
            ))
          )}
        </div>
      </div>

      {/* 底部设置按钮 */}
      <div className="clean-left-footer">
        <button className="clean-nav-btn" onClick={onSettings}>
          <span className="clean-nav-icon">⚙</span>
          <span>{t("clean.settings")}</span>
        </button>
      </div>
    </div>
  );
}
