import { useState, useEffect, useCallback } from "react";
import {
  getRecentProjects,
  removeRecentProject,
  type RecentProject,
} from "../store/projects";
import { agent } from "../store/agent";
import ProjectTypeBadge from "./ProjectTypeBadge";

type Props = {
  onOpenProject: (folderPath: string) => void;
  onClose: () => void;
};

type IndexInfo = {
  exists: boolean;
  models: string[];
  lastIndexed: string | null;
  chunkCount: number;
  indexing: boolean;
  error?: string;
};

function fmtTime(iso: string | null): string {
  if (!iso) return "从未索引";
  const d = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export default function RecentProjectsPanel({ onOpenProject, onClose }: Props) {
  const [projects, setProjects] = useState<RecentProject[]>([]);
  const [indexMap, setIndexMap] = useState<Record<string, IndexInfo>>({});
  const [currentWorkspace, setCurrentWorkspace] = useState<string>("");

  useEffect(() => {
    setProjects(getRecentProjects());
    setCurrentWorkspace(agent.getWorkspace());
  }, []);

  // 查询所有项目的索引状态
  useEffect(() => {
    const fetchAll = async () => {
      const map: Record<string, IndexInfo> = {};
      for (const p of getRecentProjects()) {
        try {
          map[p.path] = await agent.codeIndexStatus(p.path);
        } catch {
          map[p.path] = { exists: false, models: [], lastIndexed: null, chunkCount: 0, indexing: false, error: "查询失败" };
        }
      }
      setIndexMap(map);
    };
    fetchAll();
  }, []);

  const handleRemove = useCallback((e: React.MouseEvent, p: RecentProject) => {
    e.stopPropagation();
    removeRecentProject(p.path);
    setProjects(getRecentProjects());
    setIndexMap((prev) => {
      const next = { ...prev };
      delete next[p.path];
      return next;
    });
  }, []);

  const handleRebuild = useCallback(async (e: React.MouseEvent, p: RecentProject) => {
    e.stopPropagation();
    // 如果不是当前项目，先打开
    if (p.path !== currentWorkspace) {
      await onOpenProject(p.path);
      // 等待一帧后再触发重建
      setTimeout(() => agent.rebuildCodeIndex(), 500);
    } else {
      await agent.rebuildCodeIndex();
    }
    // 更新状态
    setIndexMap((prev) => ({
      ...prev,
      [p.path]: { ...prev[p.path], indexing: true },
    }));
  }, [currentWorkspace, onOpenProject]);

  const handleUpdate = useCallback(async (e: React.MouseEvent, p: RecentProject) => {
    e.stopPropagation();
    if (p.path !== currentWorkspace) {
      await onOpenProject(p.path);
      setTimeout(() => agent.updateCodeIndex(), 500);
    } else {
      await agent.updateCodeIndex();
    }
    setIndexMap((prev) => ({
      ...prev,
      [p.path]: { ...prev[p.path], indexing: true },
    }));
  }, [currentWorkspace, onOpenProject]);

  const handleDeleteIndex = useCallback(async (e: React.MouseEvent, p: RecentProject) => {
    e.stopPropagation();
    await agent.deleteCodeIndex(p.path);
    // 更新索引状态
    setIndexMap((prev) => ({
      ...prev,
      [p.path]: { exists: false, models: [], lastIndexed: null, chunkCount: 0, indexing: false },
    }));
  }, []);

  return (
    <div style={{
      height: "100%",
      display: "flex",
      flexDirection: "column",
      background: "var(--bg)",
    }}>
      <div style={{
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
        padding: "12px 20px",
        borderBottom: "1px solid var(--border)",
        flexShrink: 0,
      }}>
        <h2 style={{ fontSize: 16, fontWeight: 600, color: "var(--fg-bright)", margin: 0 }}>
          最近的项目
        </h2>
        <button
          className="tb-btn"
          onClick={onClose}
        >
          Close
        </button>
      </div>

      <div style={{ flex: 1, overflowY: "auto", padding: "16px 20px" }}>
        {projects.length === 0 ? (
          <div style={{
            textAlign: "center",
            color: "var(--fg-dim)",
            fontSize: 12,
            padding: 40,
          }}>
            暂无最近项目
          </div>
        ) : (
          <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
            {projects.map((p) => {
              const info = indexMap[p.path];
              return (
                <div
                  key={p.path}
                  title={p.path}
                  style={{
                    padding: "10px 12px",
                    borderRadius: 6,
                    background: "var(--bg-light)",
                    border: "1px solid var(--border)",
                  }}
                >
                  {/* 点击打开 */}
                  <div
                    onClick={() => onOpenProject(p.path)}
                    style={{
                      display: "flex",
                      alignItems: "center",
                      gap: 10,
                      cursor: "pointer",
                    }}
                    onMouseEnter={(e) => {
                      (e.currentTarget.parentElement as HTMLElement).style.background = "var(--bg-hover)";
                    }}
                    onMouseLeave={(e) => {
                      (e.currentTarget.parentElement as HTMLElement).style.background = "var(--bg-light)";
                    }}
                  >
                    <span style={{ fontSize: 18, flexShrink: 0 }}>&#x1F4C1;</span>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ fontSize: 13, fontWeight: 500, color: "var(--fg-bright)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                        {p.name}
                        <ProjectTypeBadge type={p.type} />
                      </div>
                      <div style={{ fontSize: 10, color: "var(--fg-dim)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", marginTop: 2 }}>
                        {p.path}
                      </div>
                    </div>
                    <button
                      onClick={(e) => handleRemove(e, p)}
                      title="从列表中移除"
                      style={{
                        background: "none",
                        border: "none",
                        color: "var(--fg-dim)",
                        fontSize: 14,
                        cursor: "pointer",
                        padding: "2px 6px",
                        borderRadius: 3,
                        flexShrink: 0,
                        opacity: 0,
                        transition: "opacity 0.1s",
                      }}
                      onMouseEnter={(e) => { (e.currentTarget as HTMLElement).style.opacity = "1"; }}
                      onMouseLeave={(e) => { (e.currentTarget as HTMLElement).style.opacity = "0"; }}
                    >
                      &times;
                    </button>
                  </div>

                  {/* 索引状态 + 操作 */}
                  <div style={{
                    marginTop: 8,
                    paddingTop: 8,
                    borderTop: "1px solid var(--border)",
                    display: "flex",
                    alignItems: "center",
                    gap: 8,
                    flexWrap: "wrap",
                  }}>
                    {info ? (
                      <>
                        {info.error ? (
                          <span style={{ fontSize: 10, color: "var(--fg-dim)" }}>{info.error}</span>
                        ) : info.indexing ? (
                          <span style={{ fontSize: 10, color: "var(--accent)" }}>
                            <span className="dot-pulse" style={{ display: "inline-block", verticalAlign: "middle", marginRight: 4 }} />
                            索引构建中...
                          </span>
                        ) : info.exists ? (
                          <span style={{ fontSize: 10, color: "var(--fg-dim)" }}>
                            已索引{info.models.length > 0 ? ` (${info.models.join(", ")})` : ""} | {info.chunkCount} 个片段 | {fmtTime(info.lastIndexed)}
                          </span>
                        ) : (
                          <span style={{ fontSize: 10, color: "var(--fg-dim)" }}>未建索引</span>
                        )}
                        <div style={{ display: "flex", gap: 4, marginLeft: "auto" }}>
                          <button
                            className="tb-btn"
                            style={{ fontSize: 10, padding: "2px 8px" }}
                            onClick={(e) => handleUpdate(e, p)}
                            disabled={info.indexing}
                          >
                            更新索引
                          </button>
                          <button
                            className="tb-btn"
                            style={{ fontSize: 10, padding: "2px 8px" }}
                            onClick={(e) => handleRebuild(e, p)}
                            disabled={info.indexing}
                          >
                            重建索引
                          </button>
                          <button
                            className="tb-btn"
                            style={{ fontSize: 10, padding: "2px 8px", color: "var(--danger, #e74c3c)" }}
                            onClick={(e) => handleDeleteIndex(e, p)}
                            disabled={info.indexing}
                          >
                            删除索引
                          </button>
                        </div>
                      </>
                    ) : (
                      <span style={{ fontSize: 10, color: "var(--fg-dim)" }}>查询中...</span>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}