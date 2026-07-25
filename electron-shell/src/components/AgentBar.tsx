import { useState, useEffect, useCallback } from "react";
import { agent } from "../store/agent";

type Props = {
  onClose: () => void;
  currentSessionId: string;
  onSelectSession: (sessionId: string) => void;
  workspaceRoot?: string;
};

type SessionItem = {
  id: string;
  state: string;
  workspaceRoot?: string;
  createdAt: number;
};

export default function AgentBar({ onClose, currentSessionId, onSelectSession, workspaceRoot }: Props) {
  const [sessions, setSessions] = useState<SessionItem[]>([]);
  const [loading, setLoading] = useState(false);

  const loadSessions = useCallback(async () => {
    try {
      const result = await agent.listSessions();
      setSessions(result.sessions ?? []);
    } catch {
      // agent-core 未就绪时不更新
    }
  }, []);

  useEffect(() => {
    loadSessions();
  }, [loadSessions]);

  const handleCreate = async () => {
    setLoading(true);
    try {
      const result = await agent.createSession(workspaceRoot);
      if (result.sessionId) {
        await loadSessions();
        onSelectSession(result.sessionId);
      }
    } catch (e) {
      console.error("create session failed", e);
    } finally {
      setLoading(false);
    }
  };

  const handleDelete = async (sessionId: string, e: React.MouseEvent) => {
    e.stopPropagation();
    try {
      await agent.deleteSession(sessionId);
      if (sessionId === currentSessionId) {
        const remaining = sessions.filter((s) => s.id !== sessionId);
        if (remaining.length > 0) {
          onSelectSession(remaining[0].id);
          agent.switchSession(remaining[0].id).catch(() => {});
        }
      }
      await loadSessions();
    } catch (e) {
      console.error("delete session failed", e);
    }
  };

  const handleSelect = (sessionId: string) => {
    if (sessionId !== currentSessionId) {
      onSelectSession(sessionId);
    }
  };

  // 按 workspaceRoot 分组
  const groups = new Map<string, SessionItem[]>();
  for (const s of sessions) {
    const key = s.workspaceRoot || "(no project)";
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(s);
  }

  // 当前项目排前面
  const sortedGroups = [...groups.entries()].sort(([a], [b]) => {
    if (a === workspaceRoot) return -1;
    if (b === workspaceRoot) return 1;
    return a.localeCompare(b);
  });

  return (
    <div className="agent-bar">
      <div className="panel-header" style={{ justifyContent: "space-between" }}>
        <span>Sessions</span>
        <button
          onClick={onClose}
          style={{
            background: "none",
            border: "none",
            color: "var(--fg-dim)",
            cursor: "pointer",
            fontSize: 14,
          }}
        >
          ×
        </button>
      </div>

      <div style={{ padding: "4px 8px" }}>
        <button
          className="tb-btn"
          onClick={handleCreate}
          disabled={loading}
          style={{ width: "100%", fontSize: 12 }}
        >
          {loading ? "Creating..." : "+ New Session"}
        </button>
      </div>

      {sessions.length === 0 && (
        <div style={{ padding: "8px", color: "var(--fg-dim)", fontSize: 12, textAlign: "center" }}>
          No sessions
        </div>
      )}

      {sortedGroups.map(([project, items]) => (
        <div key={project}>
          <div
            style={{
              padding: "4px 8px",
              fontSize: 10,
              color: "var(--fg-dim)",
              borderBottom: "1px solid var(--border)",
            }}
          >
            {project === "(no project)" ? project : project.split(/[/\\]/).pop()}
          </div>
          {items.map((s) => (
            <div
              key={s.id}
              className={`agent-bar-item ${s.id === currentSessionId ? "active" : ""}`}
              onClick={() => handleSelect(s.id)}
              style={{ cursor: "pointer", display: "flex", justifyContent: "space-between", alignItems: "center" }}
            >
              <div style={{ flex: 1, minWidth: 0 }}>
                <div>
                  {s.id === currentSessionId ? "Current" : s.id.slice(0, 8)}
                </div>
                <div style={{ color: "var(--fg-dim)", fontSize: 10 }}>
                  {new Date(s.createdAt).toLocaleDateString()}
                </div>
              </div>
              <button
                onClick={(e) => handleDelete(s.id, e)}
                style={{
                  background: "none",
                  border: "none",
                  color: "var(--fg-dim)",
                  cursor: "pointer",
                  fontSize: 12,
                  padding: "2px 4px",
                  borderRadius: 3,
                  visibility: s.id === currentSessionId && sessions.length === 1 ? "hidden" : "visible",
                }}
                title="Delete session"
              >
                ✕
              </button>
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}