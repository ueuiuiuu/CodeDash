import { useState, useEffect, useCallback, useRef, useMemo } from "react";
import { agent } from "../store/agent";

type SessionItem = {
  id: string;
  state: string;
  workspaceRoot?: string;
  title?: string;
  compressionMode?: string;
  createdAt: number;
};

type Props = {
  onClose: () => void;
  currentSessionId: string;
  onSelectSession: (sessionId: string) => void;
  workspaceRoot: string;
  isActive?: boolean;
};

function timeLabel(ts: number): string {
  const d = new Date(ts);
  const now = new Date();
  const diff = now.getTime() - d.getTime();
  if (diff < 60_000) return "just now";
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)}m ago`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)}h ago`;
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

export default function SessionPanel({
  onClose,
  currentSessionId,
  onSelectSession,
  workspaceRoot,
  isActive,
}: Props) {
  const [sessions, setSessions] = useState<SessionItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [compressionMode, setCompressionMode] = useState<"async" | "sync" | "manual">("async");

  // 行内编辑
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editValue, setEditValue] = useState("");
  const editInputRef = useRef<HTMLInputElement>(null);

  // "..." 菜单
  const [menuId, setMenuId] = useState<string | null>(null);
  const [summarizing, setSummarizing] = useState<Set<string>>(new Set());
  const [copying, setCopying] = useState<Set<string>>(new Set());

  // 置顶会话
  const [pinned, setPinned] = useState<Set<string>>(new Set());

  const load = useCallback(async () => {
    try {
      const result = await agent.listSessions(workspaceRoot || undefined);
      setSessions(result.sessions ?? []);
    } catch {
      // agent-core 未就绪
    }
  }, [workspaceRoot]);

  useEffect(() => {
    load();
  }, [load]);

  // 置顶优先，其余按创建时间降序
  const sortedSessions = useMemo(() => {
    return [...sessions].sort((a, b) => {
      const aPinned = pinned.has(a.id);
      const bPinned = pinned.has(b.id);
      if (aPinned && !bPinned) return -1;
      if (!aPinned && bPinned) return 1;
      return b.createdAt - a.createdAt;
    });
  }, [sessions, pinned]);

  const handleCreate = async () => {
    setLoading(true);
    try {
      const result = await agent.createSession(workspaceRoot, compressionMode);
      if (result.sessionId) {
        const allSessions = await agent.listSessions(workspaceRoot || undefined);
        const untitledN = nextUntitledNumber(allSessions.sessions ?? []);
        agent.request("session/title", { sessionId: result.sessionId, title: `Untitled${untitledN}` }).catch(() => {});
        await load();
        onSelectSession(result.sessionId);
      }
    } catch (e) {
      console.error("create session failed", e);
    } finally {
      setLoading(false);
    }
  };

  const handleDelete = async (sessionId: string) => {
    setMenuId(null);
    if (!window.confirm("删除后不可恢复，是否确认删除？")) return;
    try {
      await agent.deleteSession(sessionId);
      if (sessionId === currentSessionId && sessions.length > 1) {
        const remaining = sessions.filter((s) => s.id !== sessionId);
        onSelectSession(remaining[0].id);
      }
      await load();
    } catch (e) {
      console.error("delete failed", e);
    }
  };

  const handleCopy = async (sessionId: string) => {
    setMenuId(null);
    setCopying((prev) => new Set(prev).add(sessionId));
    try {
      const result = await agent.copySession(sessionId);
      if (result?.sessionId) {
        await load();
        window.dispatchEvent(new CustomEvent("udash-sessions-changed"));
      }
    } catch (e) {
      console.error("copy failed", e);
    } finally {
      setCopying((prev) => {
        const next = new Set(prev);
        next.delete(sessionId);
        return next;
      });
    }
  };

  const handleSummarize = async (sessionId: string) => {
    setMenuId(null);
    setSummarizing((prev) => new Set(prev).add(sessionId));
    try {
      await agent.generateSessionTitle(sessionId);
      await load();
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
      await load();
    } catch {
      // ignore
    }
    setEditingId(null);
  };

  const cancelRename = () => {
    setEditingId(null);
  };

  // ESC 关闭（Monaco 编辑器内不拦截，让编辑器自己处理 Find Widget 等）
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        const target = e.target as HTMLElement;
        if (target?.closest?.(".monaco-editor")) return;
        if (menuId) setMenuId(null);
        else if (editingId) cancelRename();
        else onClose();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, editingId, menuId]);

  // 监听会话变更事件（Fork/Copy 等操作后自动刷新列表）
  useEffect(() => {
    const handler = () => load();
    window.addEventListener("udash-sessions-changed", handler);
    return () => window.removeEventListener("udash-sessions-changed", handler);
  }, [load]);

  // 点击外部关闭菜单
  useEffect(() => {
    if (!menuId) return;
    const handler = (e: MouseEvent) => {
      const target = e.target as HTMLElement;
      if (!target.closest(".session-dropdown-menu")) {
        setMenuId(null);
      }
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, [menuId]);

  return (
    <div className="settings-page">
      <div className="settings-page-header">
        <h2>Sessions</h2>
        <button className="tb-btn" onClick={onClose}>Close</button>
      </div>

      <div className="settings-page-body">
        <div style={{ marginBottom: 12, display: "flex", gap: 8, alignItems: "center", flexShrink: 0 }}>
          <select
            value={compressionMode}
            onChange={(e) => setCompressionMode(e.target.value as "async" | "sync" | "manual")}
            style={{
              background: "var(--accent)",
              color: "#fff",
              border: "1px solid var(--accent)",
              borderRadius: 6,
              padding: "6px 10px",
              fontSize: 12,
              flex: 1,
            }}
          >
            <option value="async">异步模式 (Hot/Warm/Cold 分层 + 后台摘要)</option>
            <option value="sync">同步模式 (全 Hot · 90% 阻塞压缩)</option>
            <option value="manual">手动模式 (滑动窗口 · 手动 compact · 项目记忆)</option>
          </select>
          <button
            className="settings-save"
            onClick={handleCreate}
            disabled={loading}
            style={{ flexShrink: 0 }}
          >
            {loading ? "Creating..." : "+ New Session"}
          </button>
        </div>

        {sortedSessions.length === 0 && (
          <div style={{ padding: 16, color: "var(--fg-dim)", fontSize: 12, textAlign: "center" }}>
            No sessions yet for this project
          </div>
        )}

        <div style={{ flex: 1, overflowY: "auto", minHeight: 0 }}>
          {sortedSessions.map((s) => (
            <div
              key={s.id}
              className="session-row"
              style={{
                border: `1px solid ${s.id === currentSessionId ? "var(--accent)" : "var(--border)"}`,
                borderRadius: 6,
                background: "var(--bg-light)",
                marginBottom: 6,
              }}
            >
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  padding: "10px 12px",
                  cursor: isActive ? "default" : "pointer",
                  gap: 8,
                  opacity: isActive && s.id !== currentSessionId ? 0.5 : 1,
                }}
                onClick={() => {
                  if (isActive) return;
                  if (s.id !== currentSessionId) {
                    onSelectSession(s.id);
                  }
                }}
              >
                <span
                  style={{
                    width: 8,
                    height: 8,
                    borderRadius: "50%",
                    flexShrink: 0,
                    background: s.id === currentSessionId ? "var(--accent)" : "var(--fg-dim)",
                  }}
                />
                <div style={{ flex: 1, minWidth: 0 }}>
                  {editingId === s.id ? (
                    <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                      <input
                        ref={editInputRef}
                        value={editValue}
                        onChange={(e) => setEditValue(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") confirmRename();
                          if (e.key === "Escape") { cancelRename(); e.stopPropagation(); }
                        }}
                        onClick={(e) => e.stopPropagation()}
                        style={{
                          background: "var(--bg-raised)",
                          color: "var(--fg-bright)",
                          border: "1px solid var(--accent)",
                          borderRadius: 4,
                          padding: "2px 6px",
                          fontSize: 13,
                          flex: 1,
                          minWidth: 0,
                        }}
                      />
                      <button
                        onClick={(e) => { e.stopPropagation(); confirmRename(); }}
                        style={{
                          background: "var(--accent)",
                          color: "#fff",
                          border: "none",
                          borderRadius: 4,
                          padding: "2px 8px",
                          fontSize: 11,
                          cursor: "pointer",
                          flexShrink: 0,
                        }}
                      >
                        确认
                      </button>
                      <button
                        onClick={(e) => { e.stopPropagation(); cancelRename(); }}
                        style={{
                          background: "var(--bg-hover)",
                          color: "var(--fg-dim)",
                          border: "none",
                          borderRadius: 4,
                          padding: "2px 8px",
                          fontSize: 11,
                          cursor: "pointer",
                          flexShrink: 0,
                        }}
                      >
                        取消
                      </button>
                    </div>
                  ) : (
                    <div>
                      <div
                        style={{
                          fontSize: 13,
                          fontWeight: s.id === currentSessionId ? 600 : 400,
                          color: "var(--fg-bright)",
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                          whiteSpace: "nowrap",
                          display: "flex",
                          alignItems: "center",
                          gap: 4,
                        }}
                      >
                        {pinned.has(s.id) && (
                          <span style={{ flexShrink: 0, fontSize: 11 }} title="已置顶">📌</span>
                        )}
                        {s.title || "Untitled"}
                      </div>
                      <div style={{ fontSize: 10, color: "var(--fg-dim)", marginTop: 2 }}>
                        {timeLabel(s.createdAt)}
                        {s.compressionMode && (
                          <span
                            style={{
                              marginLeft: 8,
                              padding: "1px 6px",
                              borderRadius: 4,
                              background: s.compressionMode === "sync" ? "var(--bg-hover)" : "var(--bg-hover)",
                              color: s.compressionMode === "sync" ? "var(--fg-bright)" : "var(--fg-dim)",
                              fontSize: 9,
                              fontWeight: 500,
                            }}
                          >
                            {s.compressionMode === "sync" ? "同步" : s.compressionMode === "manual" ? "手动" : "异步"}
                          </span>
                        )}
                      </div>
                    </div>
                  )}
                </div>

                {/* "..." 菜单按钮 */}
                <div style={{ position: "relative", flexShrink: 0 }}>
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      setMenuId(menuId === s.id ? null : s.id);
                    }}
                    style={{
                      background: "none",
                      border: "none",
                      color: "var(--fg-dim)",
                      cursor: "pointer",
                      fontSize: 15,
                      padding: "4px 6px",
                      borderRadius: 4,
                      lineHeight: 1,
                    }}
                    title="操作"
                  >
                    ···
                  </button>
                  {menuId === s.id && (
                    <div
                      className="session-dropdown-menu"
                      style={{
                        position: "absolute",
                        right: 0,
                        top: "100%",
                        marginTop: 2,
                        background: "var(--bg-lighter)",
                        border: "1px solid var(--border)",
                        borderRadius: 4,
                        zIndex: 100,
                        boxShadow: "0 2px 12px rgba(0,0,0,0.3)",
                        overflow: "hidden",
                        minWidth: 90,
                      }}
                    >
                      <button
                        onClick={(e) => { e.stopPropagation(); handleSummarize(s.id); }}
                        disabled={summarizing.has(s.id)}
                        style={{
                          display: "block",
                          width: "100%",
                          textAlign: "left",
                          background: "none",
                          border: "none",
                          borderBottom: "1px solid var(--border)",
                          color: "var(--fg)",
                          padding: "7px 12px",
                          fontSize: 12,
                          cursor: "pointer",
                          fontFamily: "inherit",
                        }}
                      >
                        {summarizing.has(s.id) ? "..." : "Summary"}
                      </button>
                      <button
                        onClick={(e) => { e.stopPropagation(); handlePin(s.id); }}
                        style={{
                          display: "block",
                          width: "100%",
                          textAlign: "left",
                          background: "none",
                          border: "none",
                          borderBottom: "1px solid var(--border)",
                          color: "var(--fg)",
                          padding: "7px 12px",
                          fontSize: 12,
                          cursor: "pointer",
                          fontFamily: "inherit",
                        }}
                      >
                        {pinned.has(s.id) ? "Unpin" : "Pin"}
                      </button>
                      <button
                        onClick={(e) => { e.stopPropagation(); startRename(s); }}
                        style={{
                          display: "block",
                          width: "100%",
                          textAlign: "left",
                          background: "none",
                          border: "none",
                          borderBottom: "1px solid var(--border)",
                          color: "var(--fg)",
                          padding: "7px 12px",
                          fontSize: 12,
                          cursor: "pointer",
                          fontFamily: "inherit",
                        }}
                      >
                        Rename
                      </button>
                      <button
                        onClick={(e) => { e.stopPropagation(); handleCopy(s.id); }}
                        disabled={copying.has(s.id)}
                        style={{
                          display: "block",
                          width: "100%",
                          textAlign: "left",
                          background: "none",
                          border: "none",
                          borderBottom: "1px solid var(--border)",
                          color: "var(--fg)",
                          padding: "7px 12px",
                          fontSize: 12,
                          cursor: "pointer",
                          fontFamily: "inherit",
                        }}
                      >
                        {copying.has(s.id) ? "..." : "Copy"}
                      </button>
                      <button
                        onClick={(e) => { e.stopPropagation(); handleDelete(s.id); }}
                        disabled={s.id === currentSessionId && sessions.length <= 1}
                        style={{
                          display: "block",
                          width: "100%",
                          textAlign: "left",
                          background: "none",
                          border: "none",
                          color: "#ef4444",
                          padding: "7px 12px",
                          fontSize: 12,
                          cursor: "pointer",
                          fontFamily: "inherit",
                        }}
                      >
                        Delete
                      </button>
                    </div>
                  )}
                </div>
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
