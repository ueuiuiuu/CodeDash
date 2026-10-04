/**
 * learn 模式左栏：题库 / 收藏 / 文件夹 三段
 *
 * - 题库：folders 表的树，点击在中间区域打开 learn://bank/<id>
 * - 收藏：四个固定项（置顶/一级/二级/未收藏），带数量角标
 * - 文件夹：{learnRoot}/files 的真实文件树，复用 FileTree 的 TreeNode
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useT } from "../i18n";
import { editorStore, type FileNode } from "../store/editor";
import { learnStore } from "../store/learn";
import { openLearnDoc, learnDocKey } from "../store/virtual-docs";
import type { LearnFolder } from "../store/learn-types";
import type { GitChangeType } from "../store/git";
import { TreeNode } from "./FileTree";
import { useBankRevision } from "./learn/common";

type FolderNode = LearnFolder & { children: FolderNode[] };

function buildTree(list: LearnFolder[]): FolderNode[] {
  const map = new Map<number, FolderNode>();
  for (const f of list) map.set(f.id, { ...f, children: [] });
  const roots: FolderNode[] = [];
  for (const f of list) {
    const node = map.get(f.id);
    if (!node) continue;
    const parent = f.parent_id != null ? map.get(f.parent_id) : undefined;
    if (parent) parent.children.push(node);
    else roots.push(node);
  }
  return roots;
}

const COLLECTION_ITEMS: Array<{ level: number; label: string }> = [
  { level: 3, label: "置顶收藏" },
  { level: 1, label: "一级收藏" },
  { level: 2, label: "二级收藏" },
  { level: 0, label: "未收藏" },
];

export default function LearnLeftPanel() {
  const t = useT();
  const rev = useBankRevision();

  const [folders, setFolders] = useState<LearnFolder[]>([]);
  const [counts, setCounts] = useState<Record<string, number>>({});
  const [expanded, setExpanded] = useState<Set<number>>(new Set());
  const [activeKey, setActiveKey] = useState<string | null>(editorStore.state.activeFile);

  // 文件夹段
  const [filesDir, setFilesDir] = useState("");
  const [fileTree, setFileTree] = useState<FileNode[]>([]);
  const [fileExpanded, setFileExpanded] = useState<Set<string>>(new Set());
  const noop = useRef(() => {}).current;
  const emptyGitIndex = useRef(new Map<string, GitChangeType>()).current;

  // 跟随标签切换高亮
  useEffect(() => editorStore.subscribe(() => setActiveKey(editorStore.state.activeFile)), []);

  // 载入题库树与收藏数量
  useEffect(() => {
    let cancelled = false;
    Promise.all([window.udash.learnBankTree(), window.udash.learnBankCollectionCounts()])
      .then(([tree, c]) => {
        if (cancelled) return;
        const list = tree ?? [];
        setFolders(list);
        setCounts(c ?? {});
        // 顶层文件夹默认展开，二级默认收起
        setExpanded((prev) => {
          if (prev.size > 0) return prev;
          return new Set(list.filter((f) => f.parent_id === null).map((f) => f.id));
        });
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [rev]);

  // 载入文件段
  const loadFiles = useCallback(async () => {
    try {
      const { filesDir: dir } = await window.udash.learnRoot();
      setFilesDir(dir);
      const tree = await window.udash.scanDir(dir);
      setFileTree(tree);
      setFileExpanded(new Set([dir]));
    } catch {
      // 目录尚未初始化时忽略
    }
  }, []);

  useEffect(() => {
    loadFiles();
  }, [loadFiles]);

  // Agent 写完文件后（ChatPanel 一轮结束触发 onRefreshTree）刷新资料文件夹树
  useEffect(() => learnStore.subscribeFiles(() => loadFiles()), [loadFiles]);

  const tree = useMemo(() => buildTree(folders), [folders]);

  const openBank = useCallback((id: number, name: string) => {
    openLearnDoc({ kind: "bank", folderId: id }, name);
  }, []);

  // 监听 Agent 请求打开 learn 窗口（show_artifact 等）
  useEffect(() => {
    return window.udash.onLearnOpenDoc(({ key, title }) => {
      editorStore.openVirtualDoc(key, title);
    });
  }, []);

  const handleSelectFile = useCallback(async (filePath: string) => {
    const result = await window.udash.fileRead(filePath);
    if (result.content !== undefined) {
      editorStore.openFile(filePath, result.content);
    } else {
      editorStore.openFile(filePath, `// 无法读取 ${filePath}\n// ${result.error ?? "unknown error"}`);
    }
  }, []);

  const renderFolderNode = (node: FolderNode, depth: number) => {
    const isOpen = expanded.has(node.id);
    const hasChildren = node.children.length > 0;
    return (
      <div key={node.id}>
        <div
          className={`learn-tree-item ${activeKey === learnDocKey({ kind: "bank", folderId: node.id }) ? "active" : ""}`}
          style={{ paddingLeft: 8 + depth * 12 }}
          onClick={() => openBank(node.id, node.name)}
        >
          <span
            className="learn-tree-toggle"
            onClick={(e) => {
              e.stopPropagation();
              if (!hasChildren) return;
              setExpanded((prev) => {
                const next = new Set(prev);
                if (next.has(node.id)) next.delete(node.id);
                else next.add(node.id);
                return next;
              });
            }}
          >
            {hasChildren ? (isOpen ? "▾" : "▸") : "·"}
          </span>
          <span className="learn-tree-label">📁 {node.name}</span>
          <span className="learn-tree-count">{node.question_count}</span>
        </div>
        {isOpen && node.children.map((child) => renderFolderNode(child, depth + 1))}
      </div>
    );
  };

  const fileTreeRootName = filesDir.split(/[/\\]/).filter(Boolean).pop() ?? "files";

  return (
    <div className="panel learn-left">
      {/* ── 题库 ── */}
      <div className="learn-left-section">
        <div className="panel-header">
          <span style={{ flex: 1 }}>{t("learn.nav.bank")}</span>
          <button
            className="learn-icon-btn"
            title="全部题库"
            onClick={() => openBank(0, t("learn.nav.bank"))}
          >
            ⇱
          </button>
        </div>
        <div className="learn-left-body">
          {tree.length === 0 ? (
            <div className="learn-left-empty">题库为空，可在中间区域新建文件夹</div>
          ) : (
            tree.map((node) => renderFolderNode(node, 0))
          )}
        </div>
      </div>

      {/* ── 收藏 ── */}
      <div className="learn-left-section">
        <div className="panel-header">
          <span style={{ flex: 1 }}>{t("learn.nav.collection")}</span>
        </div>
        <div className="learn-left-body">
          {COLLECTION_ITEMS.map((item) => {
            const key = learnDocKey({ kind: "collection", level: item.level });
            return (
              <div
                key={item.level}
                className={`learn-tree-item ${activeKey === key ? "active" : ""}`}
                style={{ paddingLeft: 8 }}
                onClick={() => openLearnDoc({ kind: "collection", level: item.level }, item.label)}
              >
                <span className="learn-tree-label">
                  {item.level === 3 ? "📌" : item.level === 0 ? "○" : "⭐"} {item.label}
                </span>
                <span className="learn-tree-count">{counts[String(item.level)] ?? 0}</span>
              </div>
            );
          })}
        </div>
      </div>

      {/* ── 文件夹 ── */}
      <div className="learn-left-section grow">
        <div className="panel-header">
          <span style={{ flex: 1 }}>{t("learn.nav.files")}</span>
          <button className="learn-icon-btn" title="刷新" onClick={loadFiles}>
            ⟳
          </button>
        </div>
        <div className="learn-left-body">
          {filesDir ? (
            <>
              <div
                className="file-tree-item dir"
                style={{ padding: "4px 8px", fontSize: 12, userSelect: "none" }}
                onClick={() =>
                  setFileExpanded((prev) => {
                    const next = new Set(prev);
                    if (next.has(filesDir)) next.delete(filesDir);
                    else next.add(filesDir);
                    return next;
                  })
                }
              >
                {fileExpanded.has(filesDir) ? "▼" : "▶"} 📁 {fileTreeRootName}
              </div>
              {fileExpanded.has(filesDir) &&
                (fileTree.length === 0 ? (
                  <div className="learn-left-empty">这个目录是空的</div>
                ) : (
                  fileTree.map((node) => (
                    <TreeNode
                      key={node.path}
                      node={node}
                      depth={0}
                      onSelect={handleSelectFile}
                      onContextMenu={noop}
                      expandedPaths={fileExpanded}
                      onToggleExpand={(p) =>
                        setFileExpanded((prev) => {
                          const next = new Set(prev);
                          if (next.has(p)) next.delete(p);
                          else next.add(p);
                          return next;
                        })
                      }
                      renaming={null}
                      onRenameChange={noop}
                      onRenameConfirm={noop}
                      onRenameCancel={noop}
                      creating={null}
                      onCreateChange={noop}
                      onCreateConfirm={noop}
                      onCreateCancel={noop}
                      searchQuery=""
                      gitFileIndex={emptyGitIndex}
                    />
                  ))
                ))}
            </>
          ) : (
            <div className="learn-left-empty">未初始化</div>
          )}
        </div>
      </div>

      {/* ── 便携记录 / 统计入口 ── */}
      <div className="learn-left-footer">
        <button
          className={`learn-btn full ${activeKey === learnDocKey({ kind: "record" }) ? "active" : ""}`}
          onClick={() => openLearnDoc({ kind: "record" })}
        >
          📝 {t("learn.record.title")}
        </button>
        <button
          className={`learn-btn full ${activeKey === learnDocKey({ kind: "stats" }) ? "active" : ""}`}
          onClick={() => openLearnDoc({ kind: "stats" })}
        >
          📊 {t("learn.stats.title")}
        </button>
      </div>
    </div>
  );
}
