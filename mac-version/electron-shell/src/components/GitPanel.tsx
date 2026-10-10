import { useT } from "../i18n";
﻿/**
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

import { useState, useCallback, useEffect, useMemo, useRef } from "react";
import { gitStore, type GitFileStatus, type GitChangeType, initGitListener } from "../store/git";
import type { GitFileDiff, GitDiffHunk } from "../store/git";
import { gitAgentStore, type GitAgentMessage } from "../store/gitAgent";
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
  const t = useT();
  const [status, setStatus] = useState(gitStore.state.status);
  const [diff, setDiff] = useState<GitFileDiff | null>(null);
  const [selectedFile, setSelectedFile] = useState<SelectedFileInfo | null>(null);
  const [commitMsg, setCommitMsg] = useState("");
  const [loading, setLoading] = useState(false);
  const [branches, setBranches] = useState(gitStore.state.branches);
  const [showBranches, setShowBranches] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // ── Tab 状态: changes / graph / agent ──
  const [activeTab, setActiveTab] = useState<"changes" | "graph" | "agent" | "console">("changes");

  // ── Graph 数据 ──
  const [graphNodes, setGraphNodes] = useState<any[]>([]);
  const [graphLoading, setGraphLoading] = useState(false);

  // ── Merge UI ──
  const [showMerge, setShowMerge] = useState(false);
  const [mergeTarget, setMergeTarget] = useState("");

  // ── Git Agent 状态 ──
  const [gitAgentMsgs, setGitAgentMsgs] = useState<GitAgentMessage[]>([]);
  const [gitAgentStreaming, setGitAgentStreaming] = useState(false);
  const [gitAgentInput, setGitAgentInput] = useState("");
  const [gitAgentInit, setGitAgentInit] = useState(false);
  const agentChatEndRef = useRef<HTMLDivElement>(null);

  // ── Commit 详情 ──
  const [selectedCommit, setSelectedCommit] = useState<any>(null);
  const [commitDetail, setCommitDetail] = useState<any>(null);
  const [commitDetailLoading, setCommitDetailLoading] = useState(false);

  // ── Console 状态 ──
  const [consoleInput, setConsoleInput] = useState("");
  const [consoleOutput, setConsoleOutput] = useState<string[]>([]);
  const [consoleRunning, setConsoleRunning] = useState(false);
  const consoleEndRef = useRef<HTMLDivElement>(null);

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

  // ── Git Agent Store 订阅 + 初始化 ──
  useEffect(() => {
    const unsub = gitAgentStore.subscribe(() => {
      setGitAgentMsgs([...gitAgentStore.state.messages]);
      setGitAgentStreaming(gitAgentStore.state.streaming);
    });
    if (!gitAgentInit) {
      gitAgentStore.init();
      setGitAgentInit(true);
    }
    return unsub;
  }, [gitAgentInit]);

  // ── 切换 tab 时加载对应数据 ──
  useEffect(() => {
    if (activeTab === "graph" && status?.isRepo) {
      setGraphLoading(true);
      gitStore.getGraph(80).then((nodes) => {
        setGraphNodes(buildGraph(nodes));
        setGraphLoading(false);
      }).catch(() => setGraphLoading(false));
    }
  }, [activeTab, status?.isRepo]);

  // ── Agent 消息自动滚动到底部 ──
  useEffect(() => {
    if (activeTab === "agent") {
      agentChatEndRef.current?.scrollIntoView({ behavior: "smooth" });
    }
  }, [gitAgentMsgs, activeTab]);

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

  // 创建新分支
  const handleCreateBranch = useCallback(async (name: string) => {
    setLoading(true);
    setError(null);
    try {
      await gitStore.createBranch(name);
      setShowBranches(false);
      // 清空输入
      const inp = document.getElementById("new-branch-input") as HTMLInputElement;
      if (inp) inp.value = "";
    } catch (err: any) {
      setError(err.message || "Branch create failed");
    }
    setLoading(false);
  }, []);

  // Merge 分支
  const handleMerge = useCallback(async () => {
    if (!mergeTarget.trim()) return;
    setLoading(true);
    setError(null);
    try {
      const result = await gitStore.mergeBranch(mergeTarget.trim());
      setShowMerge(false);
      setMergeTarget("");
      setError(`Merged: ${result.summary}`);
    } catch (err: any) {
      setError(err.message || "Merge failed");
    }
    setLoading(false);
  }, [mergeTarget]);

  // Git Agent 发送消息
  const handleAgentSend = useCallback(async () => {
    const msg = gitAgentInput.trim();
    if (!msg || gitAgentStreaming) return;
    setGitAgentInput("");
    await gitAgentStore.chat(msg);
  }, [gitAgentInput, gitAgentStreaming]);

  // Git Agent 重置
  const handleAgentReset = useCallback(async () => {
    await gitAgentStore.reset();
  }, []);

  // Commit 详情：点击 graph node 加载详情
  const handleCommitClick = useCallback(async (commit: any) => {
    setSelectedCommit(commit);
    setCommitDetail(null);
    setCommitDetailLoading(true);
    try {
      const detail = await gitStore.getCommitDetail(commit.hash);
      setCommitDetail(detail);
    } catch {
      setCommitDetail(null);
    }
    setCommitDetailLoading(false);
  }, []);

  // Checkout 到一个 commit（detached HEAD）
  const handleCheckoutCommit = useCallback(async (hash: string) => {
    setLoading(true);
    setError(null);
    try {
      await gitStore.switchBranch(hash);
      setSelectedCommit(null);
      setCommitDetail(null);
    } catch (err: any) {
      setError(err.message || "Checkout failed");
    }
    setLoading(false);
  }, []);

  // Console: 执行 git 命令
  const handleConsoleRun = useCallback(async () => {
    const cmd = consoleInput.trim();
    if (!cmd) return;
    setConsoleRunning(true);
    const args = cmd.split(/\s+/);
    // 自动补 git 前缀（如果用户没写）
    const displayCmd = args[0] === "git" ? cmd : `git ${cmd}`;
    setConsoleOutput((prev) => [...prev, `\u003e ${displayCmd}`]);
    setConsoleInput("");
    try {
      const result = await gitStore.raw(args[0] === "git" ? args.slice(1) : args);
      const lines = (result.stdout || result.stderr || "(no output)").split("\n");
      setConsoleOutput((prev) => [...prev, ...lines]);
    } catch (err: any) {
      setConsoleOutput((prev) => [...prev, `Error: ${err.message}`]);
    }
    setConsoleRunning(false);
  }, [consoleInput]);

  // ── Graph 构建: 将线性 commit 列表转为带布局的图节点 ──
  function buildGraph(commits: any[]): any[] {
    if (commits.length === 0) return [];

    const hashIndex = new Map<string, number>();
    commits.forEach((c, i) => hashIndex.set(c.hash, i));

    // 计算每个 commit 的 lane（列位置）
    const lanes: number[] = new Array(commits.length).fill(0);
    const laneEnd: number[] = [];

    for (let i = commits.length - 1; i >= 0; i--) {
      const c = commits[i];
      let lane = 0;
      while (lane < laneEnd.length && laneEnd[lane] > i) lane++;

      if (lane >= laneEnd.length) {
        laneEnd.push(i);
      } else {
        laneEnd[lane] = i;
      }

      if (c.parents) {
        for (const ph of c.parents) {
          const pi = hashIndex.get(ph);
          if (pi !== undefined && pi > i) {
            laneEnd[lane] = Math.max(laneEnd[lane], pi);
          }
        }
      }

      lanes[i] = lane;
    }

    return commits.map((c, i) => ({
      ...c,
      lane: lanes[i],
      maxLane: laneEnd.length,
    }));
  }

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
      file_path: selectedFile.path,
      line_start: diff.hunks.length > 0 ? diff.hunks[0].oldStart : 0,
      old_lines: [],
      new_lines: lines,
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
      <div className="panel-header" style={{ gap: 4, flexWrap: "wrap" }}>
        <span style={{ fontSize: 12, fontWeight: 600, marginRight: 4 }}>Git</span>

        {/* Tab 切换 */}
        <div style={{ display: "flex", gap: 0, marginRight: 6 }}>
          {(["changes", "graph", "agent", "console"] as const).map((tab) => (
            <button
              key={tab}
              style={{
                ...toolbarBtnStyle,
                borderBottom: activeTab === tab ? "2px solid var(--accent)" : "2px solid transparent",
                fontWeight: activeTab === tab ? 600 : 400,
                fontSize: 10,
              }}
              onClick={() => setActiveTab(tab)}
            >
              {tab === "changes" ? "Changes" : tab === "graph" ? "Graph" : tab === "agent" ? "Agent" : "Console"}
            </button>
          ))}
        </div>

        {/* 分支选择器（所有 tab 均可见） */}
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
              borderRadius: 4, minWidth: 220, maxHeight: 400, overflow: "auto",
              boxShadow: "0 4px 12px rgba(0,0,0,0.3)",
            }}>
              {branches.map((b) => (
                <button
                  key={b.name}
                  style={{
                    display: "flex", alignItems: "center", gap: 4,
                    width: "100%", textAlign: "left",
                    background: b.current ? "var(--bg)" : "none",
                    border: "none", borderBottom: "1px solid var(--border)",
                    color: "var(--fg)", padding: "4px 8px", fontSize: 11,
                    cursor: "pointer", fontFamily: "inherit",
                  }}
                  onClick={() => handleSwitchBranch(b.name)}
                >
                  <span style={{ color: b.current ? "#22c55e" : "transparent", width: 12 }}>
                    {b.current ? "●" : ""}
                  </span>
                  <span style={{ flex: 1 }}>{b.name}</span>
                  {/* 非当前分支显示 merge 按钮 */}
                  {!b.current && (
                    <span
                      style={{ fontSize: 9, color: "var(--fg-dim)", cursor: "pointer" }}
                      onClick={(e) => {
                        e.stopPropagation();
                        setMergeTarget(b.name);
                        setShowMerge(true);
                        setShowBranches(false);
                      }}
                      title={`Merge ${b.name} into ${status.current}`}
                    >
                      merge→
                    </span>
                  )}
                </button>
              ))}
              <div style={{ borderTop: "1px solid var(--border)", padding: "6px 8px", display: "flex", gap: 4 }}>
                <input
                  id="new-branch-input"
                  placeholder="New branch name..."
                  style={{
                    flex: 1, background: "var(--bg)", color: "var(--fg)",
                    border: "1px solid var(--border)", borderRadius: 3, padding: "2px 6px", fontSize: 10,
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && e.currentTarget.value.trim()) {
                      handleCreateBranch(e.currentTarget.value.trim());
                    }
                  }}
                />
                <button
                  style={{ ...commitBtnStyle, padding: "2px 8px", fontSize: 10 }}
                  onClick={() => {
                    const inp = document.getElementById("new-branch-input") as HTMLInputElement;
                    if (inp?.value.trim()) handleCreateBranch(inp.value.trim());
                  }}
                >
                  Create
                </button>
              </div>
            </div>
          )}
        </div>

        <div style={{ flex: 1 }} />

        {/* 操作按钮 (Changes tab) */}
        {activeTab === "changes" && (
          <>
            <button style={toolbarBtnStyle} onClick={handlePull} disabled={loading} title="Pull">↓ Pull</button>
            <button style={toolbarBtnStyle} onClick={handlePush} disabled={loading} title="Push">↑ Push</button>
            <button style={toolbarBtnStyle} onClick={handleRefresh} disabled={loading} title="Refresh">↻</button>
          </>
        )}
        {/* 操作按钮 (Graph tab) */}
        {activeTab === "graph" && (
          <button style={toolbarBtnStyle} onClick={handleRefresh} disabled={loading} title="Refresh Graph">
            ↻ Refresh
          </button>
        )}

        {onClose && (
          <button style={toolbarBtnStyle} onClick={onClose}>✕</button>
        )}
      </div>

      {/* ── Merge 对话框 ── */}
      {showMerge && (
        <div style={{
          padding: "8px 10px", background: "rgba(59,130,246,0.1)",
          borderBottom: "1px solid var(--border)", display: "flex", alignItems: "center", gap: 8,
        }}>
          <span style={{ fontSize: 11, color: "var(--fg-dim)" }}>
            Merge <b>{mergeTarget || "(select branch)"}</b> into <b>{status.current}</b>
          </span>
          <select
            value={mergeTarget}
            onChange={(e) => setMergeTarget(e.target.value)}
            style={{
              background: "var(--bg)", color: "var(--fg)", border: "1px solid var(--border)",
              borderRadius: 3, padding: "2px 6px", fontSize: 11,
            }}
          >
            <option value="">-- select branch --</option>
            {branches.filter(b => !b.current).map((b) => (
              <option key={b.name} value={b.name}>{b.name}</option>
            ))}
          </select>
          <button
            style={{ ...commitBtnStyle, padding: "2px 10px", fontSize: 11 }}
            onClick={handleMerge}
            disabled={!mergeTarget.trim() || loading}
          >
            Merge
          </button>
          <button style={toolbarBtnStyle} onClick={() => setShowMerge(false)}>Cancel</button>
        </div>
      )}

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

      {/* ════════════════════════════════════════════════════════════════ */}
      {/* Tab: Changes */}
      {/* ════════════════════════════════════════════════════════════════ */}
      {activeTab === "changes" && (
        <>
          <div style={{ flex: 1, overflow: "auto" }}>
            {staged.length > 0 && (
              <div>
                <div style={{
                  display: "flex", alignItems: "center", padding: "6px 8px",
                  fontSize: 11, fontWeight: 600, color: "var(--fg-dim)",
                  borderBottom: "1px solid var(--border)",
                }}>
                  <span style={{ flex: 1 }}>Staged Changes ({staged.length})</span>
                  <button style={{ ...actionBtnStyle, fontSize: 10 }} onClick={() => gitStore.unstageAll()} disabled={loading}>
                    unstage all
                  </button>
                </div>
                {staged.map((f) => renderFileItem(f, true))}
              </div>
            )}
            {unstaged.length > 0 && (
              <div>
                <div style={{
                  display: "flex", alignItems: "center", padding: "6px 8px",
                  fontSize: 11, fontWeight: 600, color: "var(--fg-dim)",
                  borderBottom: "1px solid var(--border)",
                }}>
                  <span style={{ flex: 1 }}>Changes ({unstaged.length})</span>
                  <button style={{ ...actionBtnStyle, fontSize: 10 }} onClick={() => gitStore.stageAll()} disabled={loading}>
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
                  style={{ ...commitBtnStyle, opacity: commitMsg.trim() && !loading ? 1 : 0.5 }}
                  onClick={handleCommit}
                  disabled={!commitMsg.trim() || loading}
                >
                  Commit
                </button>
              </div>
            </div>
          )}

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
        </>
      )}

      {/* ════════════════════════════════════════════════════════════════ */}
      {/* Tab: Graph */}
      {/* ════════════════════════════════════════════════════════════════ */}
      {activeTab === "graph" && (
        <>
        <div style={{ flex: 1, overflow: "auto" }}>
          {graphLoading ? (
            <div style={{ padding: 20, textAlign: "center", color: "var(--fg-dim)", fontSize: 12 }}>
              Loading graph...
            </div>
          ) : graphNodes.length === 0 ? (
            <div style={{ padding: 20, textAlign: "center", color: "var(--fg-dim)", fontSize: 12 }}>
              No commits found
            </div>
          ) : (
            <GitGraphView nodes={graphNodes} branches={branches} currentBranch={status.current} onCommitClick={handleCommitClick} />
          )}
        </div>

        {/* Commit 详情面板 */}
        {selectedCommit && (
          <div style={{ flex: "0 0 200px", borderTop: "2px solid var(--border)", overflow: "auto", padding: "8px 10px" }}>
            <div style={{ display: "flex", alignItems: "center", marginBottom: 6 }}>
              <span style={{ fontSize: 12, fontWeight: 600, flex: 1 }}>
                {selectedCommit.shortHash}
              </span>
              <button style={toolbarBtnStyle} onClick={() => { setSelectedCommit(null); setCommitDetail(null); }}>✕</button>
            </div>
            {commitDetailLoading ? (
              <div style={{ color: "var(--fg-dim)", fontSize: 11 }}>Loading...</div>
            ) : commitDetail ? (
              <>
                <div style={{ fontSize: 11, marginBottom: 4 }}>
                  <div><b>{commitDetail.message}</b></div>
                  {commitDetail.body && <div style={{ color: "var(--fg-dim)", marginTop: 2 }}>{commitDetail.body}</div>}
                </div>
                <div style={{ fontSize: 10, color: "var(--fg-dim)", marginBottom: 6 }}>
                  {commitDetail.author} — {commitDetail.date}
                </div>
                {commitDetail.files?.length > 0 && (
                  <div style={{ fontSize: 10, marginBottom: 6 }}>
                    <div style={{ color: "var(--fg-dim)", marginBottom: 2 }}>Files changed:</div>
                    {commitDetail.files.map((f: string) => (
                      <div key={f} style={{ paddingLeft: 8, color: "var(--fg)" }}>{f}</div>
                    ))}
                  </div>
                )}
                <button
                  style={{ ...commitBtnStyle, padding: "3px 10px", fontSize: 10 }}
                  onClick={() => handleCheckoutCommit(selectedCommit.hash)}
                  disabled={loading}
                >
                  Checkout this commit
                </button>
              </>
            ) : (
              <div style={{ color: "var(--fg-dim)", fontSize: 11 }}>No details available</div>
            )}
          </div>
        )}
        </>
      )}

      {/* ════════════════════════════════════════════════════════════════ */}
      {/* Tab: Git Agent */}
      {/* ════════════════════════════════════════════════════════════════ */}
      {activeTab === "agent" && (
        <div style={{ flex: 1, display: "flex", flexDirection: "column", overflow: "hidden" }}>
          {/* Agent 消息列表 */}
          <div style={{ flex: 1, overflow: "auto", padding: "8px 10px" }}>
            {gitAgentMsgs.length === 0 && !gitAgentStreaming && (
              <div style={{ padding: 20, textAlign: "center", color: "var(--fg-dim)", fontSize: 12 }}>
                Git Agent ready. Ask me anything about Git — branch strategy, merge conflicts, log analysis...
              </div>
            )}
            {gitAgentMsgs.map((msg, i) => (
              <div
                key={i}
                style={{
                  marginBottom: 10,
                  padding: "8px 10px",
                  borderRadius: 6,
                  background: msg.role === "user" ? "var(--bg)" : "rgba(59,130,246,0.08)",
                  border: msg.role === "user" ? "1px solid var(--border)" : "1px solid transparent",
                  fontSize: 12,
                  lineHeight: 1.5,
                  whiteSpace: "pre-wrap",
                  wordBreak: "break-word",
                }}
              >
                <div style={{ fontSize: 10, color: "var(--fg-dim)", marginBottom: 4, fontWeight: 600 }}>
                  {msg.role === "user" ? "You" : "Git Agent"}
                </div>
                <div>{msg.content || (gitAgentStreaming && i === gitAgentMsgs.length - 1 && msg.role === "assistant" ? "Thinking..." : "")}</div>
              </div>
            ))}
            <div ref={agentChatEndRef} />
          </div>

          {/* Agent 输入区 */}
          <div style={{ borderTop: "1px solid var(--border)", padding: "8px 10px", display: "flex", gap: 6 }}>
            <input
              value={gitAgentInput}
              onChange={(e) => setGitAgentInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  handleAgentSend();
                }
              }}
              placeholder="Ask Git Agent... (Enter to send)"
              disabled={gitAgentStreaming}
              style={{
                flex: 1, background: "var(--bg)", color: "var(--fg)",
                border: "1px solid var(--border)", borderRadius: 4,
                padding: "6px 10px", fontSize: 12, fontFamily: "inherit",
                opacity: gitAgentStreaming ? 0.5 : 1,
              }}
            />
            <button
              style={{ ...commitBtnStyle, padding: "4px 12px", fontSize: 11 }}
              onClick={handleAgentSend}
              disabled={!gitAgentInput.trim() || gitAgentStreaming}
            >
              Send
            </button>
            <button
              style={{ ...toolbarBtnStyle, color: "#ef4444", fontSize: 11 }}
              onClick={handleAgentReset}
              title="Clear memory and restart"
            >
              ↺ Reset
            </button>
          </div>
        </div>
      )}

      {/* ════════════════════════════════════════════════════════════════ */}
      {/* Tab: Console — 自定义 git 命令 */}
      {/* ════════════════════════════════════════════════════════════════ */}
      {activeTab === "console" && (
        <div style={{ flex: 1, display: "flex", flexDirection: "column", overflow: "hidden" }}>
          {/* 输出区 */}
          <div style={{
            flex: 1, overflow: "auto", padding: "4px 8px",
            fontFamily: "var(--font-mono)", fontSize: 11,
            background: "var(--bg)", color: "var(--fg)",
          }}>
            {consoleOutput.length === 0 ? (
              <div style={{ padding: 20, textAlign: "center", color: "var(--fg-dim)", fontSize: 12 }}>
                Type a git command below. Example: <code>log --oneline -5</code> or <code>status</code>
                <br />(commands are prefixed with <code>git</code> automatically)
              </div>
            ) : (
              consoleOutput.map((line, i) => (
                <div
                  key={i}
                  style={{
                    padding: "1px 0",
                    color: line.startsWith(">") ? "#22c55e" : line.startsWith("Error:") ? "#ef4444" : "var(--fg)",
                    whiteSpace: "pre-wrap",
                    wordBreak: "break-all",
                  }}
                >
                  {line || " "}
                </div>
              ))
            )}
            <div ref={consoleEndRef} />
          </div>

          {/* 输入区 */}
          <div style={{ borderTop: "1px solid var(--border)", padding: "6px 8px", display: "flex", gap: 6 }}>
            <span style={{ fontSize: 11, color: "#22c55e", fontFamily: "var(--font-mono)", alignSelf: "center" }}>git</span>
            <input
              value={consoleInput}
              onChange={(e) => setConsoleInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  handleConsoleRun();
                }
              }}
              placeholder="log --oneline -10"
              disabled={consoleRunning}
              style={{
                flex: 1, background: "var(--bg)", color: "var(--fg)",
                border: "1px solid var(--border)", borderRadius: 4,
                padding: "5px 10px", fontSize: 12, fontFamily: "var(--font-mono)",
              }}
            />
            <button
              style={{ ...commitBtnStyle, padding: "4px 12px", fontSize: 11 }}
              onClick={handleConsoleRun}
              disabled={!consoleInput.trim() || consoleRunning}
            >
              Run
            </button>
            <button
              style={{ ...toolbarBtnStyle, fontSize: 11 }}
              onClick={() => setConsoleOutput([])}
              title="Clear output"
            >
              Clear
            </button>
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

// ─── Git Graph 视图 ─────────────────────────────────────

const GRAPH_COLORS = ["#22c55e", "#3b82f6", "#f59e0b", "#ef4444", "#a855f7", "#06b6d4", "#ec4899"];

function GitGraphView({
  nodes,
  branches,
  currentBranch,
  onCommitClick,
}: {
  nodes: any[];
  branches: any[];
  currentBranch: string;
  onCommitClick?: (commit: any) => void;
}) {
  // 分支名 → 颜色
  const branchColor = useMemo(() => {
    const m = new Map<string, string>();
    // 当前分支放第一位
    const sorted = [...branches].filter(b => !b.name.startsWith("remotes/"));
    sorted.sort((a, b) => (a.name === currentBranch ? -1 : b.name === currentBranch ? 1 : 0));
    sorted.forEach((b, i) => m.set(b.name, GRAPH_COLORS[i % GRAPH_COLORS.length]));
    return m;
  }, [branches, currentBranch]);

  const LANE_W = 14;
  const ROW_H = 30;

  // 检测每个 commit 上附着哪些分支名（通过 refs/heads/ 或 HEAD 指向）
  const commitBranches = useMemo(() => {
    const map = new Map<string, string[]>();
    // 简化：当前分支 HEAD 指向第一个节点
    if (nodes.length > 0) {
      map.set(nodes[0].hash, [currentBranch]);
    }
    return map;
  }, [nodes, currentBranch]);

  return (
    <div style={{ fontFamily: "var(--font-mono)", fontSize: 11 }}>
      {nodes.map((node, i) => {
        const lane = node.lane ?? 0;
        const maxLane = Math.max(node.maxLane ?? 1, 2);
        const attachedBranch = commitBranches.get(node.hash);
        const color = branchColor.get(currentBranch) || "#9ca3af";

        // 计算与父节点的连线
        const parentLines: { x1: number; y1: number; x2: number; y2: number; color: string }[] = [];
        if (node.parents) {
          for (const ph of node.parents) {
            const pi = nodes.findIndex((n: any) => n.hash === ph);
            if (pi < 0) continue;
            const pLane = nodes[pi]?.lane ?? 0;
            // 垂直向下（当前行 → 下一行）
            // 在 SVG 中，当前 commit 居中 (y=ROW_H/2)，连到下方
            parentLines.push({
              x1: lane * LANE_W + LANE_W / 2,
              y1: ROW_H / 2,
              x2: pLane * LANE_W + LANE_W / 2,
              y2: ROW_H,
              color: branchColor.get(currentBranch) || color,
            });
          }
        }

        // 垂直延续线（如果上一行有同一个 parent 指向更下层）
        const continuationLines: { x: number; color: string }[] = [];
        if (i > 0) {
          const prev = nodes[i - 1];
          if (prev?.parents) {
            for (const ph of prev.parents) {
              const pi = nodes.findIndex((n: any) => n.hash === ph);
              if (pi > i) {
                // 这个父节点在下方，当前行需要画延续竖线
                const pLane = nodes[pi]?.lane ?? 0;
                continuationLines.push({
                  x: pLane * LANE_W + LANE_W / 2,
                  color: branchColor.get(currentBranch) || color,
                });
              }
            }
          }
        }

        return (
          <div
            key={node.hash}
            style={{
              display: "flex", alignItems: "center",
              padding: "0 8px", height: ROW_H,
              borderBottom: "1px solid var(--border)",
              cursor: onCommitClick ? "pointer" : "default",
            }}
            title={`${node.hash}\n${node.author} — ${node.date}\nClick for details`}
            onClick={() => onCommitClick?.(node)}
          >
            {/* Graph 区域 — SVG */}
            <svg
              width={maxLane * LANE_W + 4}
              height={ROW_H}
              style={{ flexShrink: 0, overflow: "visible" }}
            >
              {/* 延续竖线（从上方延续下来的分支线） */}
              {continuationLines.map((cl, ci) => (
                <line key={`cont-${ci}`} x1={cl.x} y1={0} x2={cl.x} y2={ROW_H}
                  stroke={cl.color} strokeWidth={2} opacity={0.35} />
              ))}

              {/* 通向父节点的连线 */}
              {parentLines.map((pl, pi) => (
                <line key={`par-${pi}`} x1={pl.x1} y1={pl.y1} x2={pl.x2} y2={pl.y2}
                  stroke={pl.color} strokeWidth={2} opacity={0.5} />
              ))}

              {/* 当前 commit 圆点 */}
              <circle cx={lane * LANE_W + LANE_W / 2} cy={ROW_H / 2} r={4}
                fill={color} stroke="var(--fg)" strokeWidth={1} />
            </svg>

            {/* Commit 信息 */}
            <span style={{ color: "#f59e0b", marginRight: 6, fontWeight: 600, minWidth: 64, fontSize: 11 }}>
              {node.shortHash}
            </span>
            {attachedBranch && attachedBranch.map((bn) => (
              <span key={bn} style={{
                background: branchColor.get(bn) || "#9ca3af",
                color: "#000", fontSize: 9, fontWeight: 600,
                padding: "1px 5px", borderRadius: 3, marginRight: 4,
                whiteSpace: "nowrap",
              }}>
                {bn}
              </span>
            ))}
            <span style={{ flex: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
              {node.message?.split("\n")[0] || ""}
            </span>
            <span style={{ color: "var(--fg-dim)", fontSize: 9, marginLeft: 8, minWidth: 60, textAlign: "right" }}>
              {node.author?.split(" ")[0] || ""}
            </span>
            <span style={{ color: "var(--fg-dim)", fontSize: 9, marginLeft: 6, minWidth: 60, textAlign: "right" }}>
              {node.date}
            </span>
          </div>
        );
      })}
    </div>
  );
}
