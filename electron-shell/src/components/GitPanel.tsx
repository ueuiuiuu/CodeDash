/**
 * GitPanel — Git 变更面板 (仿 IDEA Changes 视图)
 *
 * 布局:
 *  ├─ 工具栏: 分支名 + 操作按钮 (Pull/Push/Refresh)
 *  ├─ 变更区域
 *  │   ├─ Staged Changes (暂存区)
 *  │   └─ Unstaged Changes (工作区)
 *  ├─ Commit 输入区
 *  └─ Diff 预览 (选中文件时)
 */

import { useState, useCallback, useEffect, useMemo } from "react";
import { gitStore, type GitFileStatus, type GitChangeType, initGitListener } from "../store/git";
import type { GitFileDiff, GitDiffHunk } from "../store/git";
import DiffPanel from "./DiffPanel";
import type { ToolDiff } from "../store/agent";

const STATUS_LABELS: Record<string, string> = {
  M: "modified",
  A: "added",
  D: "deleted",
  R: "renamed",
  C: "copied",
  U: "untracked",
  "?": "untracked",
};

const STATUS_COLORS: Record<string, string> = {
  M: "#3b82f6",  // blue
  A: "#22c55e",  // green
  D: "#ef4444",  // red
  R: "#a855f7",  // purple
  C: "#a855f7",
  U: "#9ca3af",  // gray
  "?": "#9ca3af",
};

const STATUS_ICONS: Record<string, string> = {
  M: "●",
  A: "+",
  D: "✕",
  R: "→",
  C: "→",
  U: "○",
  "?": "○",
};

type Props = {
  rootPath: string;
  onClose?: () => void;
};

/** GitPanel 中展示的选中文件信息 */
type SelectedFileInfo = {
  path: string;
  status: string;
  staged: boolean;
};

export default function GitPanel({ rootPath, onClose }: Props) {
  const [status, setStatus] = useState(gitStore.state.status);
  const [diff, setDiff] = useState<GitFileDiff | null>(null);
  const [selectedFile, setSelectedFile] = useState<SelectedFileInfo | null>(null);
  const [commitMsg, setCommitMsg] = useState("");
  const [loading, setLoading] = useState(false);
  const [branches, setBranches] = useState(gitStore.state.branches);
  const [showBranches, setShowBranches] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // 订阅 gitStore 状态
  useEffect(() => {
    return gitStore.subscribe(() => {
      setStatus(gitStore.state.status);
      setBranches(gitStore.state.branches);
    });
  }, []);

  // 初始化 Git 监听
  useEffect(() => {
    const unsub = initGitListener();
    gitStore.open(rootPath);
    return unsub;
  }, [rootPath]);

  // 分类文件
  const { staged, unstaged } = useMemo(() => {
    if (!status?.files) return { staged: [] as GitFileStatus[], unstaged: [] as GitFileStatus[] };

    const s: GitFileStatus[] = [];
    const u: GitFileStatus[] = [];

    for (const f of status.files) {
      const hasStaged = f.index !== " " && f.index !== "?";
      const hasUnstaged = f.workingTree !== " " && f.workingTree !== "?";

      if (hasStaged) {
        // 暂存区有变更
        if (hasUnstaged) {
          // 同时有暂存和工作区变更 → 显示两个条目
          s.push({ ...f, workingTree: " " });
          u.push({ ...f, index: " " });
        } else {
          s.push(f);
        }
      } else if (hasUnstaged) {
        u.push(f);
      } else if (f.index === "?" || f.workingTree === "?") {
        u.push(f);
      }
    }

    return { staged: s, unstaged: u };
  }, [status]);

  // 选中文件 → 加载 diff
  const handleSelectFile = useCallback(async (file: SelectedFileInfo) => {
    setSelectedFile(file);
    setError(null);
    try {
      const result = await gitStore.getDiff(file.path, file.staged);
      setDiff(result);
    } catch (err: any) {
      setError(err.message || "Failed to load diff");
      setDiff(null);
    }
  }, []);

  // Stage / Unstage
  const handleStage = useCallback(async (filePath: string) => {
    setLoading(true);
    try {
      await gitStore.stageFile(filePath);
    } catch (err: any) {
      setError(err.message);
    }
    setLoading(false);
  }, []);

  const handleUnstage = useCallback(async (filePath: string) => {
    setLoading(true);
    try {
      await gitStore.unstageFile(filePath);
    } catch (err: any) {
      setError(err.message);
    }
    setLoading(false);
  }, []);

  const handleDiscard = useCallback(async (filePath: string) => {
    if (!window.confirm(`确定要丢弃 "${filePath}" 的变更吗？此操作不可撤销。`)) return;
    setLoading(true);
    try {
      await gitStore.discardFile(filePath);
    } catch (err: any) {
      setError(err.message);
    }
    setLoading(false);
  }, []);

  // Commit
  const handleCommit = useCallback(async () => {
    if (!commitMsg.trim()) return;
    setLoading(true);
    setError(null);
    try {
      await gitStore.commit(commitMsg.trim());
      setCommitMsg("");
    } catch (err: any) {
      setError(err.message || "Commit failed");
    }
    setLoading(false);
  }, [commitMsg]);

  // Pull / Push
  const handlePull = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      await gitStore.pull();
    } catch (err: any) {
      setError(err.message || "Pull failed");
    }
    setLoading(false);
  }, []);

  const handlePush = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      await gitStore.push();
    } catch (err: any) {
      setError(err.message || "Push failed");
    }
    setLoading(false);
  }, []);

  const handleRefresh = useCallback(async () => {
    await gitStore.refresh();
  }, []);

  // 分支切换
  const handleSwitchBranch = useCallback(async (name: string) => {
    setLoading(true);
    setError(null);
    try {
      await gitStore.switchBranch(name);
      setShowBranches(false);
    } catch (err: any) {
      setError(err.message || "Branch switch failed");
    }
    setLoading(false);
  }, []);

  // 将 GitFileDiff 转为 ToolDiff 格式（复用 DiffPanel）
  const toolDiff = useMemo((): ToolDiff | null => {
    if (!diff || !selectedFile) return null;

    // 构建差异字符串
    const lines: string[] = [];
    for (const hunk of diff.hunks) {
      lines.push(`@@ -${hunk.oldStart},${hunk.oldLines} +${hunk.newStart},${hunk.newLines} @@`);
      for (const line of hunk.lines) {
        lines.push(line);
      }
    }

    return {
      filePath: selectedFile.path,
      oldContent: "",
      newContent: lines.join("\n"),
    };
  }, [diff, selectedFile]);

  // 渲染文件条目
  const renderFileItem = (f: GitFileStatus, isStaged: boolean) => {
    const changeType = isStaged ? f.index : f.workingTree;
    const color = STATUS_COLORS[changeType] || "#9ca3af";

    return (
      <div
        key={f.path + (isStaged ? ":staged" : ":unstaged")}
        style={{
          display: "flex",
          alignItems: "center",
          gap: 6,
          padding: "4px 8px",
          cursor: "pointer",
          background: selectedFile?.path === f.path && selectedFile?.staged === isStaged
            ? "var(--bg)" : "transparent",
          borderBottom: "1px solid var(--border)",
          fontSize: 12,
          fontFamily: "var(--font-mono)",
        }}
        onClick={() => handleSelectFile({ path: f.path, status: changeType, staged: isStaged })}
      >
        <span style={{ color, fontWeight: "bold", width: 14, textAlign: "center" }}>
          {STATUS_ICONS[changeType] || "?"}
        </span>
        <span style={{ flex: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
          {f.path}
        </span>
        <span style={{ color: "var(--fg-dim)", fontSize: 10, minWidth: 60, textAlign: "right" }}>
          {STATUS_LABELS[changeType] || changeType}
        </span>
        {/* 操作按钮 */}
        {isStaged ? (
          <button
            style={actionBtnStyle}
            onClick={(e) => { e.stopPropagation(); handleUnstage(f.path); }}
            disabled={loading}
          >
            unstage
          </button>
        ) : (
          <>
            <button
              style={actionBtnStyle}
              onClick={(e) => { e.stopPropagation(); handleStage(f.path); }}
              disabled={loading}
            >
              stage
            </button>
            <button
              style={{ ...actionBtnStyle, color: "#ef4444" }}
              onClick={(e) => { e.stopPropagation(); handleDiscard(f.path); }}
              disabled={loading}
            >
              discard
            </button>
          </>
        )}
      </div>
    );
  };

  // 非 Git 仓库
  if (!status?.isRepo) {
    return (
      <div className="panel" style={{ padding: 16 }}>
        <div style={{ color: "var(--fg-dim)", fontStyle: "italic" }}>
          当前目录不是 Git 仓库
        </div>
      </div>
    );
  }

  return (
    <div className="panel" style={{ display: "flex", flexDirection: "column", height: "100%", overflow: "hidden" }}>
      {/* ── 工具栏 ── */}
      <div className="panel-header" style={{ gap: 6, flexWrap: "wrap" }}>
        <span style={{ flex: 1, fontSize: 12, fontWeight: 600 }}>Git</span>

        {/* 分支选择器 */}
        <div style={{ position: "relative" }}>
          <button
            style={{
              ...toolbarBtnStyle,
              background: "var(--bg)",
              border: "1px solid var(--border)",
              borderRadius: 3,
              padding: "2px 8px",
              fontSize: 11,
            }}
            onClick={() => { setShowBranches(!showBranches); gitStore.getBranches(); }}
          >
            {status.current || "no branch"} ▾
            {status.ahead > 0 && ` ↑${status.ahead}`}
            {status.behind > 0 && ` ↓${status.behind}`}
          </button>

          {showBranches && (
            <div style={{
              position: "absolute", top: "100%", left: 0, zIndex: 100,
              background: "var(--bg-lighter)", border: "1px solid var(--border)",
              borderRadius: 4, minWidth: 180, maxHeight: 300, overflow: "auto",
              boxShadow: "0 4px 12px rgba(0,0,0,0.3)",
            }}>
              {branches.map((b) => (
                <button
                  key={b.name}
                  style={{
                    display: "block", width: "100%", textAlign: "left",
                    background: b.current ? "var(--bg)" : "none",
                    border: "none", borderBottom: "1px solid var(--border)",
                    color: "var(--fg)", padding: "5px 10px", fontSize: 11,
                    cursor: "pointer", fontFamily: "inherit",
                  }}
                  onClick={() => handleSwitchBranch(b.name)}
                >
                  {b.current ? "● " : "  "}{b.name}
                  {b.remote ? " (remote)" : ""}
                </button>
              ))}
            </div>
          )}
        </div>

        <button style={toolbarBtnStyle} onClick={handlePull} disabled={loading} title="Pull">↓ Pull</button>
        <button style={toolbarBtnStyle} onClick={handlePush} disabled={loading} title="Push">↑ Push</button>
        <button style={toolbarBtnStyle} onClick={handleRefresh} disabled={loading} title="Refresh">↻</button>
        {onClose && (
          <button style={toolbarBtnStyle} onClick={onClose}>✕</button>
        )}
      </div>

      {/* ── 错误提示 ── */}
      {error && (
        <div style={{
          padding: "6px 10px", background: "rgba(239,68,68,0.15)",
          color: "#ef4444", fontSize: 11, borderBottom: "1px solid var(--border)",
        }}>
          {error}
          <button style={{ marginLeft: 8, cursor: "pointer", color: "var(--fg)" }} onClick={() => setError(null)}>✕</button>
        </div>
      )}

      {/* ── 变更区域 ── */}
      <div style={{ flex: 1, overflow: "auto" }}>
        {/* 暂存区 */}
        {staged.length > 0 && (
          <div>
            <div style={{
              display: "flex", alignItems: "center", padding: "6px 8px",
              fontSize: 11, fontWeight: 600, color: "var(--fg-dim)",
              borderBottom: "1px solid var(--border)",
            }}>
              <span style={{ flex: 1 }}>Staged Changes ({staged.length})</span>
              <button
                style={{ ...actionBtnStyle, fontSize: 10 }}
                onClick={() => gitStore.unstageAll()}
                disabled={loading}
              >
                unstage all
              </button>
            </div>
            {staged.map((f) => renderFileItem(f, true))}
          </div>
        )}

        {/* 工作区 */}
        {unstaged.length > 0 && (
          <div>
            <div style={{
              display: "flex", alignItems: "center", padding: "6px 8px",
              fontSize: 11, fontWeight: 600, color: "var(--fg-dim)",
              borderBottom: "1px solid var(--border)",
            }}>
              <span style={{ flex: 1 }}>Changes ({unstaged.length})</span>
              <button
                style={{ ...actionBtnStyle, fontSize: 10 }}
                onClick={() => gitStore.stageAll()}
                disabled={loading}
              >
                stage all
              </button>
            </div>
            {unstaged.map((f) => renderFileItem(f, false))}
          </div>
        )}

        {staged.length === 0 && unstaged.length === 0 && (
          <div style={{ padding: 20, textAlign: "center", color: "var(--fg-dim)", fontSize: 12 }}>
            No changes detected
          </div>
        )}
      </div>

      {/* ── Commit 输入区 ── */}
      {staged.length > 0 && (
        <div style={{ borderTop: "1px solid var(--border)", padding: 8 }}>
          <textarea
            value={commitMsg}
            onChange={(e) => setCommitMsg(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
                e.preventDefault();
                handleCommit();
              }
            }}
            placeholder="Commit message... (Ctrl+Enter to commit)"
            rows={3}
            style={{
              width: "100%", boxSizing: "border-box",
              background: "var(--bg)", color: "var(--fg)",
              border: "1px solid var(--border)", borderRadius: 3,
              padding: "6px 8px", fontSize: 12,
              resize: "none", fontFamily: "inherit",
            }}
          />
          <div style={{ display: "flex", justifyContent: "flex-end", marginTop: 4 }}>
            <button
              style={{
                ...commitBtnStyle,
                opacity: commitMsg.trim() && !loading ? 1 : 0.5,
              }}
              onClick={handleCommit}
              disabled={!commitMsg.trim() || loading}
            >
              Commit
            </button>
          </div>
        </div>
      )}

      {/* ── Diff 预览 ── */}
      {toolDiff && selectedFile && (
        <div style={{ flex: "0 0 40%", borderTop: "2px solid var(--border)", overflow: "hidden" }}>
          <div style={{
            padding: "4px 8px", fontSize: 11, color: "var(--fg-dim)",
            borderBottom: "1px solid var(--border)", display: "flex", alignItems: "center", gap: 6,
          }}>
            <span>{selectedFile.staged ? "[staged]" : "[unstaged]"}</span>
            <span>{selectedFile.path}</span>
          </div>
          <div style={{ overflow: "auto", height: "calc(100% - 25px)" }}>
            <DiffViewInline diff={diff} />
          </div>
        </div>
      )}
    </div>
  );
}

// ─── 内联 Diff 视图（不依赖 DiffPanel 的 ToolDiff 格式） ───

function DiffViewInline({ diff }: { diff: GitFileDiff | null }) {
  if (!diff || diff.hunks.length === 0) {
    return (
      <div style={{ padding: 12, color: "var(--fg-dim)", fontSize: 12 }}>
        No differences
      </div>
    );
  }

  return (
    <div style={{ fontFamily: "var(--font-mono)", fontSize: 11, padding: "4px 0" }}>
      {diff.hunks.map((hunk, hi) => (
        <div key={hi}>
          {/* Hunk header */}
          <div style={{
            background: "rgba(59,130,246,0.08)",
            color: "var(--fg-dim)",
            padding: "2px 8px",
            fontSize: 10,
          }}>
            @@ -{hunk.oldStart},{hunk.oldLines} +{hunk.newStart},{hunk.newLines} @@
          </div>
          {/* Hunk lines */}
          {hunk.lines.map((line, li) => {
            let bg = "transparent";
            let color = "var(--fg)";
            let prefix = " ";

            if (line.startsWith("+") && !line.startsWith("+++")) {
              bg = "rgba(34,197,94,0.1)";
              color = "#22c55e";
              prefix = "+";
            } else if (line.startsWith("-") && !line.startsWith("---")) {
              bg = "rgba(239,68,68,0.1)";
              color = "#ef4444";
              prefix = "-";
            } else if (line.startsWith("@@") || line.startsWith("---") || line.startsWith("+++")) {
              color = "var(--fg-dim)";
            }

            return (
              <div
                key={li}
                style={{
                  background: bg,
                  padding: "0 8px",
                  lineHeight: "18px",
                  whiteSpace: "pre",
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                }}
              >
                <span style={{ color, userSelect: "none", width: 16, display: "inline-block" }}>{prefix}</span>
                <span style={{ color: line.startsWith("+") ? "#22c55e" : line.startsWith("-") ? "#ef4444" : "var(--fg)" }}>
                  {line.slice(1) || " "}
                </span>
              </div>
            );
          })}
        </div>
      ))}
    </div>
  );
}

// ─── 样式常量 ───

const toolbarBtnStyle: React.CSSProperties = {
  background: "none",
  border: "none",
  color: "var(--fg)",
  padding: "2px 6px",
  fontSize: 11,
  cursor: "pointer",
  fontFamily: "inherit",
  borderRadius: 3,
};

const actionBtnStyle: React.CSSProperties = {
  background: "none",
  border: "none",
  color: "var(--fg-dim)",
  padding: "1px 4px",
  fontSize: 10,
  cursor: "pointer",
  fontFamily: "inherit",
  borderRadius: 2,
};

const commitBtnStyle: React.CSSProperties = {
  background: "var(--accent)",
  border: "none",
  color: "#fff",
  padding: "4px 16px",
  fontSize: 12,
  fontWeight: 600,
  cursor: "pointer",
  borderRadius: 3,
  fontFamily: "inherit",
};