import { useState, useCallback, useEffect, useRef, useMemo } from "react";
import { editorStore } from "../store/editor";
import type { FileNode } from "../store/editor";
import { getRecentProjects, type RecentProject } from "../store/projects";
import { agent } from "../store/agent";
import { gitStore } from "../store/git";
import type { GitChangeType } from "../store/git";
import { useT, t } from "../i18n";
import ProjectTypeBadge from "./ProjectTypeBadge";

type Props = {
  root: string;
  tree: FileNode[];
  onSelect: (path: string) => void;
  onRefresh: () => void;
  onProjectSwitch?: (folderPath: string) => void;
  browserFollow?: boolean;
  onToggleBrowserFollow?: () => void;
};

type ClipItem = { path: string; isDir: boolean; isCut: boolean };

type ContextMenuState = {
  x: number;
  y: number;
  node: FileNode;
};

// 嵌套子菜单状态
type SubMenuState = {
  parentLabel: string;
  x: number;
  y: number;
};

// localStorage key
const EXPANDED_KEY_PREFIX = "udash-filetree-expanded-";

/** 从 localStorage 读取展开状态 */
function loadExpandedPaths(root: string): Set<string> {
  try {
    const raw = localStorage.getItem(EXPANDED_KEY_PREFIX + root);
    if (raw) return new Set(JSON.parse(raw));
  } catch { /* ignore */ }
  return new Set();
}

/** 保存展开状态到 localStorage */
function saveExpandedPaths(root: string, paths: Set<string>): void {
  try {
    localStorage.setItem(EXPANDED_KEY_PREFIX + root, JSON.stringify([...paths]));
  } catch { /* ignore */ }
}

/** 根据已打开文件推断需要展开的目录（跳过 learn:// 这类虚拟文档） */
function inferExpandedFromOpenFiles(root: string): Set<string> {
  const paths = new Set<string>();
  for (const f of editorStore.state.openFiles) {
    if (f.startsWith("learn://")) continue;
    let p = f.substring(0, f.lastIndexOf("/"));
    while (p && p !== root.replace(/\\/g, "/")) {
      paths.add(p);
      p = p.substring(0, p.lastIndexOf("/"));
    }
  }
  return paths;
}

// ==================== 辅助类型：菜单项 ====================

type MenuLeaf = { label: string; disabled?: boolean; onClick: () => void };
type MenuSub = { label: string; children: (MenuLeaf | MenuSub)[] };
type MenuItemDef = MenuLeaf | MenuSub;

// ==================== Git 状态色标 ====================

const GIT_STATUS_COLORS: Record<string, string> = {
  M: "#3b82f6",
  A: "#22c55e",
  D: "#ef4444",
  R: "#a855f7",
  C: "#a855f7",
  U: "#9ca3af",
  "?": "#9ca3af",
};

function GitStatusDot({ filePath, index }: { filePath: string; index: Map<string, GitChangeType> }) {
  const status = index.get(filePath);
  if (!status || status === " ") return <span style={{ width: 8, display: "inline-block", flexShrink: 0 }} />;

  const color = GIT_STATUS_COLORS[status] || "#9ca3af";
  return (
    <span
      style={{
        width: 6,
        height: 6,
        borderRadius: "50%",
        backgroundColor: color,
        display: "inline-block",
        flexShrink: 0,
        marginTop: 1,
      }}
    />
  );
}

// ==================== 右键菜单渲染组件 ====================

function ContextMenu({
  x,
  y,
  items,
  subMenu,
  onSubOpen,
  onSubClose,
  onClose,
}: {
  x: number;
  y: number;
  items: MenuItemDef[];
  subMenu: SubMenuState | null;
  onSubOpen: (s: SubMenuState) => void;
  onSubClose: () => void;
  onClose: () => void;
}) {
  const closeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const scheduleClose = () => {
    closeTimerRef.current = setTimeout(() => onSubClose(), 150);
  };
  const cancelClose = () => {
    if (closeTimerRef.current) {
      clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
  };
  return (
    <div
      style={{
        position: "fixed",
        left: x,
        top: y,
        background: "var(--bg-lighter)",
        border: "1px solid var(--border)",
        borderRadius: 4,
        zIndex: 1000,
        boxShadow: "0 4px 16px rgba(0,0,0,0.4)",
        overflow: "visible",
        minWidth: 180,
        fontFamily: "inherit",
      }}
      onMouseDown={(e) => e.stopPropagation()}
    >
      {items.map((item, i) => {
        if ("children" in item) {
          // 带子菜单的项
          return (
            <div key={i} style={{ position: "relative" }}>
              <button
                style={{
                  display: "block", width: "100%", textAlign: "left",
                  background: subMenu?.parentLabel === item.label ? "var(--bg)" : "none",
                  border: "none", borderBottom: "1px solid var(--border)",
                  color: "var(--fg)", padding: "6px 12px", fontSize: 12,
                  cursor: "pointer", fontFamily: "inherit",
                }}
                onMouseEnter={(e) => {
                  cancelClose();
                  const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
                  onSubOpen({ parentLabel: item.label, x: rect.right, y: rect.top });
                }}
                onMouseLeave={scheduleClose}
              >
                {item.label} ▸
              </button>
            </div>
          );
        }
        // 叶子菜单项
        return (
          <button
            key={i}
            onClick={(e) => { e.stopPropagation(); item.onClick(); }}
            style={{
              display: "block", width: "100%", textAlign: "left",
              background: "none", border: "none",
              borderBottom: "1px solid var(--border)",
              color: item.disabled ? "var(--fg-dim)" : "var(--fg)",
              padding: "6px 12px", fontSize: 12,
              cursor: item.disabled ? "default" : "pointer",
              fontFamily: "inherit",
            }}
          >
            {item.label}
          </button>
        );
      })}
      {/* 嵌套子菜单 */}
      {subMenu && (
        <div
          style={{
            position: "fixed",
            left: subMenu.x,
            top: subMenu.y,
            background: "var(--bg-lighter)",
            border: "1px solid var(--border)",
            borderRadius: 4,
            zIndex: 1001,
            boxShadow: "0 4px 12px rgba(0,0,0,0.3)",
            minWidth: 160,
          }}
          onMouseEnter={cancelClose}
          onMouseLeave={scheduleClose}
        >
          {(items.find((it) => "children" in it && it.label === subMenu.parentLabel) as MenuSub | undefined)?.children.map((child, j) => {
            if ("children" in child) return null;
            return (
              <button
                key={j}
                onClick={(e) => { e.stopPropagation(); child.onClick(); }}
                style={{
                  display: "block", width: "100%", textAlign: "left",
                  background: "none", border: "none",
                  borderBottom: "1px solid var(--border)",
                  color: "var(--fg)", padding: "5px 10px", fontSize: 12,
                  cursor: "pointer", fontFamily: "inherit",
                }}
              >
                {child.label}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

// ==================== 搜索过滤 ====================

/** 递归过滤文件树，保留匹配项及其祖先 */
function filterTree(nodes: FileNode[], query: string): FileNode[] {
  if (!query.trim()) return nodes;
  const lower = query.toLowerCase();
  const result: FileNode[] = [];
  for (const node of nodes) {
    const nameMatch = node.name.toLowerCase().includes(lower);
    if (node.isDir && node.children) {
      const filteredChildren = filterTree(node.children, query);
      if (nameMatch || filteredChildren.length > 0) {
        result.push({ ...node, children: filteredChildren.length > 0 ? filteredChildren : node.children });
      }
    } else if (nameMatch) {
      result.push(node);
    }
  }
  return result;
}

// ==================== TreeNode ====================

/**
 * 文件树节点。
 * 导出给 learn 模式的左栏「文件夹」段复用（不需要右键菜单与重命名/新建态）。
 */
export function TreeNode({
  node,
  depth,
  onSelect,
  onContextMenu,
  expandedPaths,
  onToggleExpand,
  renaming,
  onRenameChange,
  onRenameConfirm,
  onRenameCancel,
  creating,
  onCreateChange,
  onCreateConfirm,
  onCreateCancel,
  searchQuery,
  gitFileIndex,
}: {
  node: FileNode;
  depth: number;
  onSelect: (path: string) => void;
  onContextMenu: (e: React.MouseEvent, node: FileNode) => void;
  expandedPaths: Set<string>;
  onToggleExpand: (path: string) => void;
  renaming: { path: string; value: string } | null;
  onRenameChange: (v: string) => void;
  onRenameConfirm: () => void;
  onRenameCancel: () => void;
  creating: { parentPath: string; type: "file" | "dir"; value: string } | null;
  onCreateChange: (v: string) => void;
  onCreateConfirm: () => void;
  onCreateCancel: () => void;
  searchQuery: string;
  gitFileIndex: Map<string, GitChangeType>;
}) {
  const expanded = expandedPaths.has(node.path);

  // 高亮搜索匹配的文字
  const highlightName = (name: string) => {
    if (!searchQuery.trim()) return name;
    const idx = name.toLowerCase().indexOf(searchQuery.toLowerCase());
    if (idx === -1) return name;
    return (
      <>
        {name.slice(0, idx)}
        <mark style={{ background: "var(--accent)", color: "#fff", borderRadius: 2, padding: "0 1px" }}>
          {name.slice(idx, idx + searchQuery.length)}
        </mark>
        {name.slice(idx + searchQuery.length)}
      </>
    );
  };

  // 显示创建输入框（仅文件夹节点下）
  if (creating && node.isDir && creating.parentPath === node.path + "/") {
    return (
      <>
        <div
          className="file-tree-item dir"
          style={{ paddingLeft: 8 + depth * 14 }}
          onClick={() => onToggleExpand(node.path)}
        >
          {expanded ? "▼ " : "▶ "}{node.name}
        </div>
        <div style={{ paddingLeft: 8 + (depth + 1) * 14, display: "flex", alignItems: "center", gap: 4, paddingRight: 8 }}>
          <input
            autoFocus
            value={creating.value}
            onChange={(e) => onCreateChange(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") onCreateConfirm();
              if (e.key === "Escape") { onCreateCancel(); e.stopPropagation(); }
            }}
            placeholder={creating.type === "file" ? t("filetree.fileNamePlaceholder") : t("filetree.folderNamePlaceholder")}
            style={{
              flex: 1,
              background: "var(--bg)",
              color: "var(--fg-bright)",
              border: "1px solid var(--accent)",
              borderRadius: 3,
              padding: "2px 6px",
              fontSize: 12,
              minWidth: 0,
            }}
          />
          <span style={{ fontSize: 10 }}>{creating.type === "file" ? "📄" : "📁"}</span>
        </div>
        {expanded &&
          node.children?.map((child) => (
            <TreeNode key={child.path} node={child} depth={depth + 1} onSelect={onSelect} onContextMenu={onContextMenu}
              expandedPaths={expandedPaths} onToggleExpand={onToggleExpand}
              renaming={renaming} onRenameChange={onRenameChange} onRenameConfirm={onRenameConfirm} onRenameCancel={onRenameCancel}
              creating={creating} onCreateChange={onCreateChange} onCreateConfirm={onCreateConfirm} onCreateCancel={onCreateCancel}
              searchQuery={searchQuery} gitFileIndex={gitFileIndex} />
          ))}
      </>
    );
  }

  if (node.isDir) {
    return (
      <>
        <div
          className="file-tree-item dir"
          style={{ paddingLeft: 8 + depth * 14 }}
          onClick={() => onToggleExpand(node.path)}
          onContextMenu={(e) => onContextMenu(e, node)}
        >
          {expanded ? "▼ " : "▶ "}{highlightName(node.name)}
        </div>
        {expanded &&
          node.children?.map((child) => (
            <TreeNode key={child.path} node={child} depth={depth + 1} onSelect={onSelect} onContextMenu={onContextMenu}
              expandedPaths={expandedPaths} onToggleExpand={onToggleExpand}
              renaming={renaming} onRenameChange={onRenameChange} onRenameConfirm={onRenameConfirm} onRenameCancel={onRenameCancel}
              creating={creating} onCreateChange={onCreateChange} onCreateConfirm={onCreateConfirm} onCreateCancel={onCreateCancel}
              searchQuery={searchQuery} gitFileIndex={gitFileIndex} />
          ))}
      </>
    );
  }

  // 重命名中
  if (renaming && renaming.path === node.path) {
    return (
      <div style={{ paddingLeft: 8 + depth * 14, display: "flex", alignItems: "center", gap: 4, paddingRight: 8 }}>
        <input
          autoFocus
          value={renaming.value}
          onChange={(e) => onRenameChange(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") onRenameConfirm();
            if (e.key === "Escape") { onRenameCancel(); e.stopPropagation(); }
          }}
          onBlur={onRenameConfirm}
          style={{
            flex: 1,
            background: "var(--bg)",
            color: "var(--fg-bright)",
            border: "1px solid var(--accent)",
            borderRadius: 3,
            padding: "2px 6px",
            fontSize: 12,
            minWidth: 0,
          }}
        />
      </div>
    );
  }

  return (
    <div
      className="file-tree-item file"
      style={{ paddingLeft: 8 + depth * 14, display: "flex", alignItems: "center", gap: 4 }}
      onClick={() => onSelect(node.path)}
      onContextMenu={(e) => onContextMenu(e, node)}
    >
      <GitStatusDot filePath={node.path} index={gitFileIndex} />
      {highlightName(node.name)}
    </div>
  );
}

// ==================== FileTree 主组件 ====================

export default function FileTree({ root, tree, onSelect, onRefresh, onProjectSwitch, browserFollow, onToggleBrowserFollow }: Props) {
  const t = useT();
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
  const [subMenu, setSubMenu] = useState<SubMenuState | null>(null);
  const [clipboard, setClipboard] = useState<ClipItem | null>(null);
  const [renaming, setRenaming] = useState<{ path: string; value: string } | null>(null);
  const [creating, setCreating] = useState<{ parentPath: string; type: "file" | "dir"; value: string } | null>(null);
  const [projectMenuOpen, setProjectMenuOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const projectBtnRef = useRef<HTMLButtonElement>(null);

  // ── Git 文件状态跟踪 ──
  const [gitFileIndex, setGitFileIndex] = useState<Map<string, GitChangeType>>(new Map());
  useEffect(() => {
    return gitStore.subscribe(() => {
      setGitFileIndex(new Map(gitStore.getFileIndex()));
    });
  }, []);

  // 文件跟随：Agent 操作文件时自动展开并选中
  const [fileFollow, setFileFollow] = useState(() => {
    return localStorage.getItem("udash_file_follow") === "on";
  });
  const toggleFileFollow = useCallback(() => {
    setFileFollow((prev) => {
      const next = !prev;
      localStorage.setItem("udash_file_follow", next ? "on" : "off");
      return next;
    });
  }, []);

  // 监听 Agent 文件变更 → 自动展开并选中
  useEffect(() => {
    if (!fileFollow) return;
    const unsub = agent.onFileChanged((filePath: string) => {
      // 展开该文件的所有上级目录
      setExpandedPaths((prev) => {
        const next = new Set(prev);
        let p = filePath.replace(/\\/g, "/");
        // 去掉文件名，逐级添加父目录
        const lastSep = p.lastIndexOf("/");
        if (lastSep > 0) {
          p = p.substring(0, lastSep);
          while (p && p !== root.replace(/\\/g, "/")) {
            next.add(p);
            const sep = p.lastIndexOf("/");
            if (sep <= 0) break;
            p = p.substring(0, sep);
          }
        }
        next.add(root);
        saveExpandedPaths(root, next);
        return next;
      });
      // 选中文件
      onSelect(filePath);
    });
    return unsub;
  }, [fileFollow, root, onSelect]);

  // ---------- 展开状态持久化 ----------

  const [expandedPaths, setExpandedPaths] = useState<Set<string>>(() => {
    const stored = loadExpandedPaths(root);
    if (stored.size > 0) {
      stored.add(root); // 确保 root 展开
      return stored;
    }
    // 无持久化记录时，根据已打开文件推断 + root 默认展开
    const inferred = inferExpandedFromOpenFiles(root);
    inferred.add(root);
    return inferred;
  });

  // root 变化时重新加载
  useEffect(() => {
    const stored = loadExpandedPaths(root);
    if (stored.size > 0) {
      stored.add(root);
      setExpandedPaths(new Set(stored));
    } else {
      const inferred = inferExpandedFromOpenFiles(root);
      inferred.add(root);
      setExpandedPaths(inferred);
    }
  }, [root]);

  const toggleExpand = useCallback((path: string) => {
    setExpandedPaths((prev) => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      saveExpandedPaths(root, next);
      return next;
    });
  }, [root]);

  // ---------- 搜索过滤 ----------

  const filteredTree = useMemo(() => {
    if (!searchQuery.trim()) return tree;
    return filterTree(tree, searchQuery);
  }, [tree, searchQuery]);

  // 搜索时自动展开包含匹配项的目录
  useEffect(() => {
    if (!searchQuery.trim()) return;
    const toExpand = new Set<string>();
    const collect = (nodes: FileNode[]) => {
      for (const n of nodes) {
        if (n.isDir && n.children) {
          const filtered = filterTree(n.children, searchQuery);
          if (filtered.length > 0) {
            toExpand.add(n.path);
            collect(n.children);
          }
        }
      }
    };
    collect(tree);
    if (toExpand.size > 0) {
      setExpandedPaths((prev) => {
        const next = new Set(prev);
        for (const p of toExpand) next.add(p);
        saveExpandedPaths(root, next);
        return next;
      });
    }
  }, [searchQuery, tree, root]);

  // ---------- 项目下拉 ----------

  useEffect(() => {
    if (!projectMenuOpen) return;
    const handler = (e: MouseEvent) => {
      if (projectBtnRef.current && !projectBtnRef.current.contains(e.target as Node)) {
        setProjectMenuOpen(false);
      }
    };
    document.addEventListener("click", handler);
    return () => document.removeEventListener("click", handler);
  }, [projectMenuOpen]);

  const recentProjects = getRecentProjects().filter((p) => p.path !== root);

  // 点击外部关闭菜单
  useEffect(() => {
    if (!contextMenu) return;
    const handler = () => {
      setContextMenu(null);
      setSubMenu(null);
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, [contextMenu]);

  // 刷新并关闭菜单
  const refreshAndClose = useCallback(async () => {
    setContextMenu(null);
    setSubMenu(null);
    setRenaming(null);
    setCreating(null);
    await onRefresh();
  }, [onRefresh]);

  // 右键菜单
  const handleContextMenu = useCallback((e: React.MouseEvent, node: FileNode) => {
    e.preventDefault();
    e.stopPropagation();
    setContextMenu({ x: e.clientX, y: e.clientY, node });
    setSubMenu(null);
  }, []);

  // 新建文件
  const handleNewFile = useCallback((parentPath: string) => {
    const np = parentPath.replace(/\\/g, "/");
    const p = np.endsWith("/") ? np : np + "/";
    setCreating({ parentPath: p, type: "file", value: "" });
    setContextMenu(null);
    setSubMenu(null);
  }, []);

  // 新建文件夹
  const handleNewFolder = useCallback((parentPath: string) => {
    const np = parentPath.replace(/\\/g, "/");
    const p = np.endsWith("/") ? np : np + "/";
    setCreating({ parentPath: p, type: "dir", value: "" });
    setContextMenu(null);
    setSubMenu(null);
  }, []);

  const confirmCreate = useCallback(async () => {
    if (!creating || !creating.value.trim()) {
      // 没输入名：直接取消，不创建
      setCreating(null);
      return;
    }
    let fileName = creating.value.trim();
    // 文件创建：如果名字不含 . 则自动加 .txt
    if (creating.type === "file" && !fileName.includes(".")) {
      fileName += ".txt";
    }
    const fullPath = creating.parentPath + fileName;
    try {
      if (creating.type === "file") {
        await window.udash.fileCreate(fullPath);
      } else {
        await window.udash.dirCreate(fullPath);
      }
    } catch { /* ignore */ }
    await refreshAndClose();
  }, [creating, refreshAndClose]);

  // 删除
  const handleDelete = useCallback(async (targetPath: string) => {
    try {
      await window.udash.fileDelete(targetPath);
    } catch { /* ignore */ }
    await refreshAndClose();
  }, [refreshAndClose]);

  // 重命名
  const startRename = useCallback((nodePath: string) => {
    const name = nodePath.split("/").pop() || "";
    setRenaming({ path: nodePath, value: name });
    setContextMenu(null);
    setSubMenu(null);
  }, []);

  const confirmRename = useCallback(async () => {
    if (!renaming || !renaming.value.trim()) {
      setRenaming(null);
      return;
    }
    const parts = renaming.path.split("/");
    parts.pop();
    const newPath = parts.join("/") + "/" + renaming.value.trim();
    try {
      await window.udash.fileRename(renaming.path, newPath);
    } catch { /* ignore */ }
    await refreshAndClose();
  }, [renaming, refreshAndClose]);

  // 复制
  const handleCopy = useCallback((node: FileNode) => {
    setClipboard({ path: node.path, isDir: node.isDir, isCut: false });
    setContextMenu(null);
    setSubMenu(null);
  }, []);

  // 剪切
  const handleCut = useCallback((node: FileNode) => {
    setClipboard({ path: node.path, isDir: node.isDir, isCut: true });
    setContextMenu(null);
    setSubMenu(null);
  }, []);

  // 粘贴
  const handlePaste = useCallback(async (targetDirPath: string) => {
    if (!clipboard) return;
    const name = clipboard.path.split("/").pop() || "";
    const dest = targetDirPath.endsWith("/") ? targetDirPath + name : targetDirPath + "/" + name;

    try {
      if (clipboard.isCut) {
        await window.udash.fileRename(clipboard.path, dest);
        setClipboard(null);
      } else {
        if (clipboard.isDir) {
          await window.udash.dirCreate(dest);
        } else {
          await window.udash.fileCreate(dest);
          const result = await window.udash.fileRead(clipboard.path);
          if (result.content !== undefined) {
            await window.udash.fileWrite(dest, result.content);
          }
        }
      }
    } catch { /* ignore */ }
    await refreshAndClose();
  }, [clipboard, refreshAndClose]);

  // 复制路径
  const copyPath = useCallback((nodePath: string) => {
    navigator.clipboard.writeText(nodePath).catch(() => {});
    setContextMenu(null);
    setSubMenu(null);
  }, []);

  // 复制相对路径
  const copyRelativePath = useCallback((nodePath: string) => {
    const rel = root ? nodePath.replace(root.replace(/\\/g, "/"), "").replace(/^\//, "") : nodePath;
    navigator.clipboard.writeText(rel).catch(() => {});
    setContextMenu(null);
    setSubMenu(null);
  }, [root]);

  // 终端打开
  const openInTerminal = useCallback((nodePath: string) => {
    const dir = contextMenu?.node.isDir ? nodePath : nodePath.substring(0, nodePath.lastIndexOf("/"));
    window.udash.openTerminal(dir || nodePath).catch(() => {});
    setContextMenu(null);
    setSubMenu(null);
  }, [contextMenu]);

  // 资源管理器打开
  const openInExplorer = useCallback(async (nodePath: string) => {
    await window.udash.openExplorer(nodePath);
    setContextMenu(null);
    setSubMenu(null);
  }, []);

  // 构建菜单项（支持嵌套子菜单）
  const buildMenuItems = (): MenuItemDef[] => {
    if (!contextMenu) return [];
    const { node } = contextMenu;
    const items: MenuItemDef[] = [];

    // --- 新建子菜单（所有节点都显示，文件节点在父目录下新建） ---
    {
      const newParentPath = node.isDir ? node.path : node.path.substring(0, node.path.lastIndexOf("/"));
      items.push({
        label: t("filetree.new"),
        children: [
          { label: t("filetree.newFile"), onClick: () => handleNewFile(newParentPath) },
          { label: t("filetree.newFolder"), onClick: () => handleNewFolder(newParentPath) },
        ],
      });
    }

    // --- 打开子菜单 ---
    {
      const dirPath = node.isDir ? node.path : node.path.substring(0, node.path.lastIndexOf("/"));
      items.push({
        label: t("filetree.open"),
        children: [
          { label: t("filetree.openInTerminal"), onClick: () => openInTerminal(node.path) },
          { label: t("filetree.openInExplorer"), onClick: () => openInExplorer(dirPath) },
        ],
      });
    }

    // --- 编辑操作 ---
    items.push({ label: t("filetree.copy"), onClick: () => handleCopy(node) });
    items.push({ label: t("filetree.cut"), onClick: () => handleCut(node) });

    if (node.isDir && clipboard) {
      items.push({ label: t("filetree.paste"), onClick: () => handlePaste(node.path) });
    }

    items.push({ label: t("filetree.copyPath"), onClick: () => copyPath(node.path) });
    items.push({ label: t("filetree.copyRelativePath"), onClick: () => copyRelativePath(node.path) });
    items.push({ label: t("filetree.rename"), onClick: () => startRename(node.path) });
    items.push({ label: t("common.delete"), onClick: () => handleDelete(node.path) });

    return items;
  };

  const menuItems = buildMenuItems();

  // 归一化 root 路径（统一正斜杠 + 末尾斜杠）
  const rootPathSlash = useMemo(() => {
    const p = root.replace(/\\/g, "/");
    return p.endsWith("/") ? p : p + "/";
  }, [root]);

  return (
    <div className="panel" style={{ position: "relative" }}>
      {/* Explorer 标题栏 */}
      <div className="panel-header" style={{ gap: 4 }}>
        <span style={{ flex: 1 }}>Explorer</span>
        {/* 文件图标：回到当前文件夹 */}
        <button
          className="filetree-icon-btn"
          title={t("filetree.refresh")}
          onClick={() => onRefresh()}
          style={{
            background: "none", border: "none", cursor: "pointer",
            padding: "2px 4px", fontSize: 14, color: "var(--fg-dim)",
          }}
        >
          📂
        </button>
        {/* 搜索图标 */}
        <button
          className="filetree-icon-btn"
          title={t("filetree.search")}
          onClick={() => {
            setSearchOpen(!searchOpen);
            if (searchOpen) setSearchQuery("");
          }}
          style={{
            background: searchOpen ? "var(--bg)" : "none",
            border: "none", cursor: "pointer",
            padding: "2px 4px", fontSize: 14, color: "var(--fg-dim)",
            borderRadius: 3,
          }}
        >
          🔍
        </button>
        {/* 文件跟随按钮：Agent 操作文件时自动展开并选中 */}
        <button
          className="filetree-icon-btn"
          title={fileFollow ? t("filetree.followOn") : t("filetree.followOff")}
          onClick={toggleFileFollow}
          style={{
            background: fileFollow ? "var(--accent-alpha)" : "none",
            border: fileFollow ? "1px solid var(--accent)" : "none",
            cursor: "pointer",
            padding: "2px 4px", fontSize: 14, color: fileFollow ? "var(--accent)" : "var(--fg-dim)",
            borderRadius: 3,
          }}
        >
          📍
        </button>
        {/* 浏览器跟随按钮：Agent 使用浏览器时自动打开标签页 */}
        {onToggleBrowserFollow && (
          <button
            className="filetree-icon-btn"
            title={browserFollow ? t("filetree.browserFollowOn") : t("filetree.browserFollowOff")}
            onClick={onToggleBrowserFollow}
            style={{
              background: browserFollow ? "var(--accent-alpha)" : "none",
              border: browserFollow ? "1px solid var(--accent)" : "none",
              cursor: "pointer",
              padding: "2px 4px", fontSize: 14, color: browserFollow ? "var(--accent)" : "var(--fg-dim)",
              borderRadius: 3,
            }}
          >
            🌐
          </button>
        )}
        {onProjectSwitch && (
          <div style={{ position: "relative" }}>
            <button
              ref={projectBtnRef}
              className="filetree-project-btn"
              onClick={(e) => { e.stopPropagation(); setProjectMenuOpen(!projectMenuOpen); }}
            >
              Project ▾
            </button>
            {projectMenuOpen && (
              <div className="filetree-project-menu">
                {recentProjects.length === 0 ? (
                  <div className="filetree-project-empty">{t("filetree.noRecent")}</div>
                ) : (
                  recentProjects.map((p) => (
                    <button
                      key={p.path}
                      className="filetree-project-item"
                      onClick={() => {
                        setProjectMenuOpen(false);
                        onProjectSwitch(p.path);
                      }}
                      title={p.path}
                    >
                      <span className="filetree-project-name">{p.name}</span>
                      <ProjectTypeBadge type={p.type} />
                      <span className="filetree-project-path">{p.path}</span>
                    </button>
                  ))
                )}
                <div className="filetree-project-sep" />
                <button
                  className="filetree-project-item"
                  onClick={async () => {
                    setProjectMenuOpen(false);
                    const folderPath = await window.udash.openFolder();
                    if (folderPath) onProjectSwitch(folderPath);
                  }}
                >
                  <span className="filetree-project-name">📂 {t("filetree.openProject")}</span>
                </button>
              </div>
            )}
          </div>
        )}
      </div>

      {/* 当前文件夹名 — 点击 toggle 展开/收起，右键弹出菜单 */}
      {root && (
        <div
          className="file-tree-item dir"
          style={{
            padding: "4px 12px",
            cursor: "pointer",
            display: "flex",
            alignItems: "center",
            gap: 6,
            fontSize: 13,
            fontWeight: 500,
            userSelect: "none",
          }}
          onClick={() => toggleExpand(root)}
          onContextMenu={(e) => {
            const rootNode: FileNode = {
              name: root.split(/[\\/]/).filter(Boolean).pop() || root,
              path: root,
              isDir: true,
              children: tree,
            };
            handleContextMenu(e, rootNode);
          }}
          title={t("filetree.rootTitle")}
        >
          {expandedPaths.has(root) ? "▼" : "▶"} 📁 {root.split(/[\\/]/).filter(Boolean).pop() || root}
        </div>
      )}

      {/* 搜索输入框 — 仅在 root 展开时显示 */}
      {searchOpen && expandedPaths.has(root) && (
        <div style={{ padding: "4px 8px" }}>
          <input
            autoFocus
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Escape") { setSearchOpen(false); setSearchQuery(""); } }}
            placeholder={t("filetree.searchPlaceholder")}
            style={{
              width: "100%",
              boxSizing: "border-box",
              background: "var(--bg)",
              color: "var(--fg-bright)",
              border: "1px solid var(--border)",
              borderRadius: 3,
              padding: "3px 6px",
              fontSize: 12,
            }}
          />
        </div>
      )}

      {/* 文件树 — 仅在 root 展开时显示 */}
      {expandedPaths.has(root) && (
      <>
        {/* root 层级创建输入框（顶部文件夹名右键新建时使用） */}
        {creating && creating.parentPath === rootPathSlash && (
          <div style={{ padding: "2px 8px", display: "flex", alignItems: "center", gap: 4 }}>
            <input
              autoFocus
              value={creating.value}
              onChange={(e) => setCreating((p) => (p ? { ...p, value: e.target.value } : null))}
              onKeyDown={(e) => {
                if (e.key === "Enter") confirmCreate();
                if (e.key === "Escape") { setCreating(null); e.stopPropagation(); }
              }}
              onBlur={confirmCreate}
              placeholder={creating.type === "file" ? t("filetree.fileNamePlaceholder") : t("filetree.folderNamePlaceholder")}
              style={{
                flex: 1,
                background: "var(--bg)",
                color: "var(--fg-bright)",
                border: "1px solid var(--accent)",
                borderRadius: 3,
                padding: "2px 6px",
                fontSize: 12,
                minWidth: 0,
              }}
            />
            <span style={{ fontSize: 10 }}>{creating.type === "file" ? "📄" : "📁"}</span>
          </div>
        )}
        <div style={{ padding: "4px 0" }}>
        {filteredTree.length === 0 ? (
          <div className="file-tree-item" style={{ color: "var(--fg-dim)", fontStyle: "italic" }}>
            {searchQuery ? t("filetree.noMatch") : t("filetree.noWorkspace")}
          </div>
        ) : (
          filteredTree.map((node) => (
            <TreeNode
              key={node.path}
              node={node}
              depth={0}
              onSelect={(path) => {
                onSelect(path);
                if (searchOpen) { setSearchOpen(false); setSearchQuery(""); }
              }}
              onContextMenu={handleContextMenu}
              expandedPaths={expandedPaths}
              onToggleExpand={toggleExpand}
              renaming={renaming}
              onRenameChange={(v) => setRenaming((p) => (p ? { ...p, value: v } : null))}
              onRenameConfirm={confirmRename}
              onRenameCancel={() => setRenaming(null)}
              creating={creating}
              onCreateChange={(v) => setCreating((p) => (p ? { ...p, value: v } : null))}
              onCreateConfirm={confirmCreate}
              onCreateCancel={() => setCreating(null)}
              searchQuery={searchQuery}
              gitFileIndex={gitFileIndex}
            />
          ))
        )}
      </div>
      </>
      )}

      {/* 右键菜单 */}
      {contextMenu && (
        <ContextMenu
          x={contextMenu.x}
          y={contextMenu.y}
          items={menuItems}
          subMenu={subMenu}
          onSubOpen={setSubMenu}
          onSubClose={() => setSubMenu(null)}
          onClose={() => { setContextMenu(null); setSubMenu(null); }}
        />
      )}

      {/* 剪切/复制状态提示 */}
      {clipboard && (
        <div style={{
          position: "absolute", bottom: 0, left: 0, right: 0,
          padding: "4px 12px", fontSize: 10,
          color: "var(--fg-dim)",
          borderTop: "1px solid var(--border)",
          background: "var(--bg)",
        }}>
          {clipboard.isCut ? t("filetree.cutLabel") : t("filetree.copyLabel")}{clipboard.path.split("/").pop()}
        </div>
      )}
    </div>
  );
}