import { useT } from "../i18n";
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

function getDateGroup(ts: number): string {
  const d = new Date(ts);
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const yesterday = new Date(today.getTime() - 86400000);
  const weekAgo = new Date(today.getTime() - 7 * 86400000);
  if (d >= today) return "今天";
  if (d >= yesterday) return "昨天";
  if (d >= weekAgo) return "最近7天";
  return "更早";
}

function timeLabel(ts: number): string {
  const d = new Date(ts);
  const now = new Date();
  const diff = now.getTime() - d.getTime();
  if (diff < 60_000) return "刚刚";
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)}分钟前`;
  if (diff < 86_400_000) return `${d.getHours().toString().padStart(2, "0")}:${d.getMinutes().toString().padStart(2, "0")}`;
  return `${d.getMonth() + 1}/${d.getDate()}`;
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
  const t = useT();
  const [sessions, setSessions] = useState<SessionItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [search, setSearch] = useState("");
  const [compressionMode, setCompressionMode] = useState<"async" | "sync" | "manual">("async");
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editValue, setEditValue] = useState("");
  const editInputRef = useRef<HTMLInputElement>(null);
  const [menuId, setMenuId] = useState<string | null>(null);
  const [summarizing, setSummarizing] = useState<Set<string>>(new Set());
  const [copying, setCopying] = useState<Set<string>>(new Set());
  const [pinned, setPinned] = useState<Set<string>>(new Set());
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [deleteConfirmId, setDeleteConfirmId] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);

  const load = useCallback(async () => {
    try {
      const result = await agent.listSessions(workspaceRoot || undefined);
      setSessions(result.sessions ?? []);
    } catch {}
  }, [workspaceRoot]);

  useEffect(() => { load(); }, [load]);

  const filteredSessions = useMemo(() => {
    if (!search.trim()) return sessions;
    const q = search.toLowerCase();
    return sessions.filter((s) => (s.title || "").toLowerCase().includes(q));
  }, [sessions, search]);

  const grouped = useMemo(() => {
    const result: { label: string; items: SessionItem[] }[] = [];
    const groups: Record<string, SessionItem[]> = {};

    const sorted = [...filteredSessions].sort((a, b) => {
      const aPinned = pinned.has(a.id);
      const bPinned = pinned.has(b.id);
      if (aPinned && !bPinned) return -1;
      if (!aPinned && bPinned) return 1;
      return b.createdAt - a.createdAt;
    });

    for (const s of sorted) {
      const group = getDateGroup(s.createdAt);
      if (!groups[group]) groups[group] = [];
      groups[group].push(s);
    }

    const order = ["今天", "昨天", "最近7天", "更早"];
    for (const label of order) {
      if (groups[label]) result.push({ label, items: groups[label] });
    }
    return result;
  }, [filteredSessions, pinned]);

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

  const handleDeleteClick = (sessionId: string) => {
    setMenuId(null);
    setDeleteConfirmId(sessionId);
  };

  const handleDeleteConfirm = async () => {
    const sessionId = deleteConfirmId;
    if (!sessionId) return;
    setDeleteConfirmId(null);
    setDeleting(true);
    try {
      await agent.deleteSession(sessionId);
      if (sessionId === currentSessionId) {
        const remaining = sessions.filter((s) => s.id !== sessionId);
        if (remaining.length > 0) {
          onSelectSession(remaining[0].id);
          agent.switchSession(remaining[0].id).catch(() => {});
        } else {
          const result = await agent.createSession(workspaceRoot, compressionMode);
          if (result.sessionId) onSelectSession(result.sessionId);
        }
      }
      await load();
    } catch (e) {
      console.error("delete failed", e);
    } finally {
      setDeleting(false);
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
      if (next.has(sessionId)) next.delete(sessionId);
      else next.add(sessionId);
      return next;
    });
  };

  const confirmRename = async () => {
    if (!editingId) return;
    const newTitle = editValue.trim();
    try {
      await agent.request("session/title", { sessionId: editingId, title: newTitle || "Untitled" });
      await load();
    } catch {}
    setEditingId(null);
  };

  const cancelRename = () => setEditingId(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (menuId) setMenuId(null);
        else if (editingId) cancelRename();
        else onClose();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, editingId, menuId]);

  useEffect(() => {
    const handler = () => load();
    window.addEventListener("udash-sessions-changed", handler);
    return () => window.removeEventListener("udash-sessions-changed", handler);
  }, [load]);

  useEffect(() => {
    if (!menuId) return;
    const handler = (e: MouseEvent) => {
      const target = e.target as HTMLElement;
      if (!target.closest(".session-dropdown-menu") && !target.closest(".session-more-btn")) {
        setMenuId(null);
      }
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, [menuId]);

  const dropdownBtnStyle: React.CSSProperties = {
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
  };

  return (
    <>
    <div
      className="session-panel-root"
      style={{
        display: "flex",
        flexDirection: "column",
        height: "100%",
        background: "var(--bg)",
        overflow: "hidden",
      }}
    >
      {/* Header */}
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          padding: "14px 16px 10px",
          borderBottom: "1px solid var(--border)",
          flexShrink: 0,
        }}
      >
        <span style={{ fontSize: 15, fontWeight: 600, color: "var(--fg-bright)" }}>
          {t("session.title")}
        </span>
        <button
          onClick={onClose}
          title={t("session.close")}
          style={{
            background: "none",
            border: "none",
            color: "var(--fg-dim)",
            fontSize: 18,
            cursor: "pointer",
            padding: "2px 6px",
            lineHeight: 1,
            borderRadius: 4,
          }}
          onMouseEnter={(e) => (e.currentTarget.style.background = "var(--bg-hover)")}
          onMouseLeave={(e) => (e.currentTarget.style.background = "none")}
        >
          ✕
        </button>
      </div>

      {/* Search */}
      <div style={{ padding: "10px 16px 8px", flexShrink: 0 }}>
        <input
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder={t("session.search")}
          style={{
            width: "100%",
            padding: "7px 10px",
            fontSize: 13,
            background: "var(--bg-light)",
            border: "1px solid var(--border)",
            borderRadius: 6,
            color: "var(--fg)",
            outline: "none",
            boxSizing: "border-box",
            transition: "border-color 0.15s",
          }}
          onFocus={(e) => (e.currentTarget.style.borderColor = "var(--accent)")}
          onBlur={(e) => (e.currentTarget.style.borderColor = "var(--border)")}
        />
      </div>

      {/* New Session / Compression mode */}
      <div
        style={{
          padding: "0 16px 10px",
          flexShrink: 0,
          display: "flex",
          gap: 6,
        }}
      >
        <button
          onClick={handleCreate}
          disabled={loading}
          style={{
            flex: 1,
            padding: "7px 0",
            fontSize: 13,
            background: "var(--accent)",
            color: "#fff",
            border: "none",
            borderRadius: 6,
            cursor: loading ? "not-allowed" : "pointer",
            opacity: loading ? 0.6 : 1,
          }}
        >
          {loading ? t("session.creating") : t("session.newChat")}
        </button>
        <select
          value={compressionMode}
          onChange={(e) => setCompressionMode(e.target.value as "async" | "sync" | "manual")}
          title={t("session.compactMode")}
          style={{
            background: "var(--bg-light)",
            color: "var(--fg-dim)",
            border: "1px solid var(--border)",
            borderRadius: 6,
            padding: "6px 4px",
            fontSize: 11,
            outline: "none",
            cursor: "pointer",
          }}
        >
          <option value="async">{t("session.compressionAsync")}</option>
          <option value="sync">{t("session.compressionSync")}</option>
          <option value="manual">{t("session.compressionManual")}</option>
        </select>
      </div>

      {/* Session list */}
      <div style={{ flex: 1, overflowY: "auto", minHeight: 0 }}>
        {grouped.length === 0 && (
          <div
            style={{
              padding: 32,
              textAlign: "center",
              color: "var(--fg-dim)",
              fontSize: 13,
            }}
          >
            {search ? "无匹配对话" : "暂无对话记录"}
          </div>
        )}
        {grouped.map((group) => (
          <div key={group.label}>
            <div
              style={{
                padding: "8px 16px 4px",
                fontSize: 11,
                fontWeight: 600,
                color: "var(--fg-dim)",
                letterSpacing: "0.5px",
              }}
            >
              {group.label}
            </div>
            {group.items.map((s) => (
              <div
                key={s.id}
                style={{
                  position: "relative",
                  padding: "9px 16px",
                  cursor: isActive && s.id !== currentSessionId ? "default" : "pointer",
                  background:
                    s.id === currentSessionId
                      ? "var(--accent-alpha)"
                      : hoveredId === s.id
                        ? "var(--bg-hover)"
                        : "transparent",
                  borderLeft:
                    s.id === currentSessionId
                      ? "3px solid var(--accent)"
                      : "3px solid transparent",
                  opacity: isActive && s.id !== currentSessionId ? 0.45 : 1,
                  transition: "background 0.12s",
                }}
                onMouseEnter={() => setHoveredId(s.id)}
                onMouseLeave={() => {
                  setHoveredId(null);
                  if (menuId === s.id) setMenuId(null);
                }}
                onClick={() => {
                  if (isActive) return;
                  if (s.id !== currentSessionId) {
                    onSelectSession(s.id);
                    agent.switchSession(s.id).catch(() => {});
                  }
                  onClose();
                }}
              >
                <div style={{ display: "flex", alignItems: "flex-start", gap: 4 }}>
                  {/* Title + meta */}
                  <div style={{ flex: 1, minWidth: 0 }}>
                    {editingId === s.id ? (
                      <div style={{ display: "flex", alignItems: "center", gap: 4 }}>
                        <input
                          ref={editInputRef}
                          value={editValue}
                          onChange={(e) => setEditValue(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === "Enter") confirmRename();
                            if (e.key === "Escape") {
                              cancelRename();
                              e.stopPropagation();
                            }
                          }}
                          onClick={(e) => e.stopPropagation()}
                          style={{
                            flex: 1,
                            background: "var(--bg-raised)",
                            color: "var(--fg-bright)",
                            border: "1px solid var(--accent)",
                            borderRadius: 4,
                            padding: "2px 6px",
                            fontSize: 13,
                            minWidth: 0,
                          }}
                        />
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            confirmRename();
                          }}
                          className="session-rename-btn"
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
                          确定
                        </button>
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            cancelRename();
                          }}
                          className="session-rename-btn"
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
                      <>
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
                            <span style={{ flexShrink: 0, fontSize: 11 }} title="已置顶">
                              📌
                            </span>
                          )}
                          {s.title || "新对话"}
                        </div>
                        <div
                          style={{
                            fontSize: 11,
                            color: "var(--fg-dim)",
                            marginTop: 2,
                            overflow: "hidden",
                            textOverflow: "ellipsis",
                            whiteSpace: "nowrap",
                          }}
                        >
                          {s.compressionMode && (
                            <span
                              style={{
                                display: "inline-block",
                                padding: "0 5px",
                                marginRight: 6,
                                borderRadius: 3,
                                background: "var(--bg-hover)",
                                fontSize: 10,
                                color: "var(--fg-dim)",
                              }}
                            >
                              {s.compressionMode === "sync"
                                ? "同步"
                                : s.compressionMode === "manual"
                                  ? "手动"
                                  : t("session.compressionAsync")}
                            </span>
                          )}
                          {timeLabel(s.createdAt)}
                        </div>
                      </>
                    )}
                  </div>

                  {/* "..." menu button — only visible on row hover */}
                  {hoveredId === s.id && editingId !== s.id && (
                    <div style={{ position: "relative", flexShrink: 0 }}>
                      <button
                        className="session-more-btn"
                        onClick={(e) => {
                          e.stopPropagation();
                          setMenuId(menuId === s.id ? null : s.id);
                        }}
                        style={{
                          background: "none",
                          border: "none",
                          color: "var(--fg-dim)",
                          fontSize: 18,
                          cursor: "pointer",
                          padding: "0 4px",
                          lineHeight: 1,
                          borderRadius: 4,
                        }}
                        onMouseEnter={(e) =>
                          (e.currentTarget.style.background = "var(--bg-hover)")
                        }
                        onMouseLeave={(e) =>
                          (e.currentTarget.style.background = "none")
                        }
                      >
                        ⋯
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
                            onClick={(e) => {
                              e.stopPropagation();
                              handleSummarize(s.id);
                            }}
                            disabled={summarizing.has(s.id)}
                            style={dropdownBtnStyle}
                          >
                            {summarizing.has(s.id) ? "..." : "Summary"}
                          </button>
                          <button
                            onClick={(e) => {
                              e.stopPropagation();
                              handlePin(s.id);
                            }}
                            style={dropdownBtnStyle}
                          >
                            {pinned.has(s.id) ? "Unpin" : "Pin"}
                          </button>
                          <button
                            onClick={(e) => {
                              e.stopPropagation();
                              startRename(s);
                            }}
                            style={dropdownBtnStyle}
                          >
                            Rename
                          </button>
                          <button
                            onClick={(e) => {
                              e.stopPropagation();
                              handleCopy(s.id);
                            }}
                            disabled={copying.has(s.id)}
                            style={dropdownBtnStyle}
                          >
                            {copying.has(s.id) ? "..." : "Copy"}
                          </button>
                          <button
                            onClick={(e) => {
                              e.stopPropagation();
                              handleDeleteClick(s.id);
                            }}
                            disabled={s.id === currentSessionId && sessions.length <= 1}
                            style={{
                              ...dropdownBtnStyle,
                              color: "#ef4444",
                              borderBottom: "none",
                            }}
                          >
                            Delete
                          </button>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              </div>
            ))}
          </div>
        ))}
      </div>
    </div>
    {deleteConfirmId && (
      <>
        <div
          style={{
            position: "fixed",
            inset: 0,
            zIndex: 9999,
            background: "rgba(0,0,0,0.5)",
          }}
          onClick={() => setDeleteConfirmId(null)}
        />
        <div
          style={{
            position: "fixed",
            top: "50%",
            left: "50%",
            transform: "translate(-50%,-50%)",
            zIndex: 10000,
            background: "var(--bg-lighter)",
            border: "1px solid var(--border)",
            borderRadius: 8,
            padding: "20px 24px",
            minWidth: 320,
            boxShadow: "0 8px 32px rgba(0,0,0,0.4)",
          }}
          onKeyDown={(e) => {
            if (e.key === "Escape") setDeleteConfirmId(null);
          }}
        >
          <div style={{ fontSize: 15, fontWeight: 600, color: "var(--fg-bright)", marginBottom: 8 }}>
            确认删除
          </div>
          <div style={{ fontSize: 13, color: "var(--fg-dim)", marginBottom: 20, lineHeight: 1.6 }}>
            此操作不可恢复，确定要删除该会话吗？
          </div>
          <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
            <button
              onClick={() => setDeleteConfirmId(null)}
              disabled={deleting}
              style={{
                padding: "7px 16px",
                fontSize: 13,
                background: "var(--bg-hover)",
                color: "var(--fg)",
                border: "1px solid var(--border)",
                borderRadius: 6,
                cursor: deleting ? "not-allowed" : "pointer",
                fontFamily: "inherit",
                opacity: deleting ? 0.5 : 1,
              }}
            >
              取消
            </button>
            <button
              onClick={handleDeleteConfirm}
              disabled={deleting}
              style={{
                padding: "7px 16px",
                fontSize: 13,
                background: "#ef4444",
                color: "#fff",
                border: "none",
                borderRadius: 6,
                cursor: deleting ? "not-allowed" : "pointer",
                fontFamily: "inherit",
                opacity: deleting ? 0.6 : 1,
              }}
            >
              {deleting ? "删除中..." : "确认删除"}
            </button>
          </div>
        </div>
      </>
    )}
    </>
  );
}
