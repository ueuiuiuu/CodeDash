import { useT, t } from "../i18n";
import { useState, useCallback, useEffect, useRef } from "react";
import BrowserPanel from "./BrowserPanel";
import MarkdownView from "./MarkdownView";
import FileTree from "./FileTree";
import { agent } from "../store/agent";

type RightTab = "files" | "preview" | "browser" | "scheduler";

type FileViewState = {
  path: string;
  content: string;
} | null;

type FileNode = {
  name: string;
  path: string;
  isDir: boolean;
  children?: FileNode[];
};

type Props = {
  workspaceRoot: string;
  viewFile: FileViewState;
  onClose: () => void;
  /** 文件树数据 */
  fileTree?: FileNode[];
  /** 选择文件回调 */
  onSelectFile?: (filePath: string) => void;
  /** 刷新文件树 */
  onRefreshTree?: () => void;
};

export default function CleanRightPanel({
  workspaceRoot,
  viewFile,
  onClose,
  fileTree = [],
  onSelectFile,
  onRefreshTree,
}: Props) {
  const t = useT();
  const [activeTab, setActiveTab] = useState<RightTab>("files");
  // 当 viewFile 更新时，如果是可预览类型自动切到 preview
  const lastViewFileRef = useRef<FileViewState>(null);

  useEffect(() => {
    if (viewFile && viewFile !== lastViewFileRef.current) {
      lastViewFileRef.current = viewFile;
      if (isPreviewable(viewFile.path)) {
        setActiveTab("preview");
      }
    }
  }, [viewFile]);

  return (
    <div className="clean-right-panel">
      {/* 标签栏 */}
      <div className="clean-right-tabs">
        <div className="clean-right-tab-list">
          <button
            className={`clean-right-tab${activeTab === "files" ? " active" : ""}`}
            onClick={() => setActiveTab("files")}
          >
            文件
          </button>
          <button
            className={`clean-right-tab${activeTab === "preview" ? " active" : ""}`}
            onClick={() => setActiveTab("preview")}
          >
            预览
          </button>
          <button
            className={`clean-right-tab${activeTab === "browser" ? " active" : ""}`}
            onClick={() => setActiveTab("browser")}
          >
            浏览器
          </button>
          <button
            className={`clean-right-tab${activeTab === "scheduler" ? " active" : ""}`}
            onClick={() => setActiveTab("scheduler")}
          >
            定时任务
          </button>
        </div>
        <button className="clean-right-close" onClick={onClose} title="关闭右侧面板">
          ×
        </button>
      </div>

      {/* 内容区 */}
      <div className="clean-right-content">
        {activeTab === "files" && (
          <div style={{ display: "flex", height: "100%" }}>
            {/* 左侧：文件树 */}
            <div style={{
              width: 200,
              minWidth: 140,
              borderRight: "1px solid var(--border)",
              overflow: "auto",
              flexShrink: 0,
            }}>
              <FileTree
                root={workspaceRoot}
                tree={fileTree}
                onSelect={(path) => onSelectFile?.(path)}
                onRefresh={onRefreshTree ?? (() => {})}
              />
            </div>
            {/* 右侧：文件内容 */}
            <div style={{ flex: 1, minWidth: 0 }}>
              <FileViewer viewFile={viewFile} />
            </div>
          </div>
        )}
        {activeTab === "preview" && (
          <PreviewTab viewFile={viewFile} />
        )}
        {activeTab === "browser" && (
          <div className="clean-browser-wrapper">
            <BrowserPanel />
          </div>
        )}
        {activeTab === "scheduler" && (
          <SchedulerPanel workspaceRoot={workspaceRoot} />
        )}
      </div>
    </div>
  );
}

// ============ 可预览检测 ============

function isPreviewable(filePath: string): boolean {
  const lower = filePath.toLowerCase();
  return lower.endsWith(".html") || lower.endsWith(".htm") ||
    lower.endsWith(".md") || lower.endsWith(".markdown");
}

// ============ 预览标签页 ============

function PreviewTab({ viewFile }: { viewFile: FileViewState }) {
  if (!viewFile) {
    return (
      <div className="clean-file-empty">
        <div className="clean-file-empty-icon">🔍</div>
        <div className="clean-file-empty-text">
          通过 Agent 对话打开 .html 或 .md 文件即可预览
        </div>
      </div>
    );
  }

  if (!isPreviewable(viewFile.path)) {
    return (
      <div className="clean-file-empty">
        <div className="clean-file-empty-icon">⚠️</div>
        <div className="clean-file-empty-text">
          {t("preview.notSupported")}
        </div>
        <div className="clean-file-empty-sub">
          仅支持 .html 和 .md 文件
        </div>
      </div>
    );
  }

  const lower = viewFile.path.toLowerCase();
  if (lower.endsWith(".md") || lower.endsWith(".markdown")) {
    return (
      <div style={{ height: "100%", overflow: "auto", padding: "12px 16px" }}>
        <MarkdownView content={viewFile.content} />
      </div>
    );
  }

  // HTML: 通过 Blob URL 渲染
  return <HtmlPreview content={viewFile.content} />;
}

function HtmlPreview({ content }: { content: string }) {
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const blobUrlRef = useRef<string>("");

  useEffect(() => {
    const blob = new Blob([content], { type: "text/html; charset=utf-8" });
    blobUrlRef.current = URL.createObjectURL(blob);
    if (iframeRef.current) {
      iframeRef.current.src = blobUrlRef.current;
    }
    return () => {
      if (blobUrlRef.current) {
        URL.revokeObjectURL(blobUrlRef.current);
      }
    };
  }, [content]);

  return (
    <iframe
      ref={iframeRef}
      style={{
        width: "100%",
        height: "100%",
        border: "none",
        background: "#fff",
      }}
      sandbox="allow-scripts allow-same-origin"
      title="preview"
    />
  );
}

// ============ 只读文件查看器 ============

function FileViewer({ viewFile }: { viewFile: FileViewState }) {
  if (!viewFile) {
    return (
      <div className="clean-file-empty">
        <div className="clean-file-empty-icon">📄</div>
        <div className="clean-file-empty-text">
          通过 Agent 对话中的工具调用结果点击打开文件
        </div>
        <div className="clean-file-empty-sub">
          文件将以只读模式显示
        </div>
      </div>
    );
  }

  return (
    <div className="clean-file-viewer">
      <div className="clean-file-header">
        <span className="clean-file-name">{viewFile.path.split(/[/\\]/).pop()}</span>
        <span className="clean-file-path">{viewFile.path}</span>
      </div>
      <div className="clean-file-editor">
        <pre className="clean-file-code">{viewFile.content}</pre>
      </div>
    </div>
  );
}

// ============ 定时任务面板 ============

function SchedulerPanel({ workspaceRoot }: { workspaceRoot: string }) {
  const [tasks, setTasks] = useState<any[]>([]);
  const [running, setRunning] = useState(false);
  // 活跃的自动化会话: taskId → sessionId
  const [activeSessions, setActiveSessions] = useState<Map<string, string>>(new Map());
  // 会话的 todos: sessionId → todos
  const [sessionTodos, setSessionTodos] = useState<Map<string, any[]>>(new Map());

  const load = useCallback(async () => {
    try {
      const result = (await agent.request("automation/list", {
        projectPath: workspaceRoot,
      })) as { tasks: any[] };
      setTasks(result.tasks ?? []);
    } catch {
      setTasks([]);
    }
  }, [workspaceRoot]);

  // 每 3 秒刷新任务列表（更快同步）
  useEffect(() => {
    if (workspaceRoot) load();
    const interval = setInterval(load, 3_000);
    return () => clearInterval(interval);
  }, [workspaceRoot, load]);

  // 调度器状态轮询
  useEffect(() => {
    const poll = () => {
      agent.request("automation/status", {})
        .then((r: any) => setRunning(r?.running ?? false))
        .catch(() => {});
    };
    poll();
    const interval = setInterval(poll, 5_000);
    return () => clearInterval(interval);
  }, []);

  // 监听自动化事件：记录活跃会话、加载 todos
  useEffect(() => {
    const unsub = agent.onNotification("automation/task-due", (event: any) => {
      if (event?.type === "automation_started" && event?.taskId && event?.sessionId) {
        setActiveSessions(prev => new Map(prev).set(event.taskId, event.sessionId));
        // 轮询该会话的 todos
        const pollTodos = () => {
          agent.request("todo/status", { sessionId: event.sessionId })
            .then((r: any) => {
              if (r?.todos) {
                setSessionTodos(prev => new Map(prev).set(event.sessionId, r.todos));
              }
            })
            .catch(() => {});
        };
        pollTodos();
        const t = setInterval(pollTodos, 5_000);
        // 30分钟后停止轮询
        setTimeout(() => clearInterval(t), 1_800_000);
      }
      if (event?.type === "automation_completed" || event?.type === "automation_failed") {
        if (event?.taskId) {
          setActiveSessions(prev => {
            const next = new Map(prev);
            next.delete(event.taskId);
            return next;
          });
        }
      }
    });
    return unsub;
  }, []);

  const fmtNext = (t: any): string => {
    if (!t.nextRun) return "—";
    const d = new Date(t.nextRun);
    const now = new Date();
    const diff = d.getTime() - now.getTime();
    if (diff < 0) {
      // 已到期的任务：如果是间隔任务，说明刚执行完，显示「即将...」
      return t.lastRun ? "下次: 计算中..." : "已到期";
    }
    if (diff < 60_000) return "下次: <1分";
    if (diff < 3_600_000) return `下次: ${Math.floor(diff / 60_000)}分`;
    if (diff < 86_400_000) return `下次: ${Math.floor(diff / 3_600_000)}时`;
    return `下次: ${Math.floor(diff / 86_400_000)}天`;
  };

  const enabledTasks = tasks.filter((t: any) => t.enabled);

  return (
    <div className="clean-scheduler-panel">
      <div style={{
        padding: "8px 12px",
        borderBottom: "1px solid var(--border)",
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
        flexShrink: 0,
      }}>
        <span style={{ fontSize: 11, fontWeight: 600, color: "var(--fg-bright)" }}>
          定时任务 ({enabledTasks.length}/{tasks.length})
        </span>
        <span style={{
          fontSize: 9,
          padding: "1px 6px",
          borderRadius: 3,
          background: running ? "rgba(64, 192, 128, 0.15)" : "rgba(128,128,128,0.15)",
          color: running ? "#40c080" : "var(--fg-dim)",
        }}>
          {running ? "运行中" : "已停止"}
        </span>
      </div>
      <div style={{ flex: 1, overflow: "auto", padding: "8px 12px", minHeight: 0 }}>
        {enabledTasks.length === 0 ? (
          <div style={{ fontSize: 10, color: "var(--fg-dim)", textAlign: "center", padding: 20 }}>
            {tasks.length === 0 ? "暂无自动化任务" : "无启用的定时任务"}
          </div>
        ) : (
          enabledTasks.map((t: any) => {
            const sid = activeSessions.get(t.id);
            const todos = sid ? sessionTodos.get(sid) : undefined;
            return (
            <div
              key={t.id}
              style={{
                padding: "8px 10px",
                marginBottom: 6,
                borderRadius: 6,
                background: sid ? "rgba(64,128,255,0.06)" : "var(--bg-light)",
                border: sid ? "1px solid rgba(64,128,255,0.25)" : "1px solid var(--border)",
              }}
            >
              <div style={{ fontSize: 11, fontWeight: 500, color: "var(--fg-bright)", marginBottom: 2 }}>
                {t.name}
                {sid && (
                  <span style={{ fontSize: 9, color: "#4080ff", marginLeft: 6 }}>{t("cleanRight.executing")}</span>
                )}
              </div>
              <div style={{ fontSize: 9, color: "var(--fg-dim)", marginBottom: 2 }}>
                {t.chainTasks?.length || 0} 个链任务
              </div>
              <div style={{
                fontSize: 10,
                color: "var(--accent)",
                display: "flex",
                justifyContent: "space-between",
              }}>
                <span>{fmtNext(t)}</span>
                {t.lastRun && (
                  <span style={{ fontSize: 9, color: "var(--fg-dim)" }}>
                    上次: {new Date(t.lastRun).toLocaleTimeString()}
                  </span>
                )}
              </div>
              {/* To-dos */}
              {todos && todos.length > 0 && (
                <div style={{ marginTop: 6, borderTop: "1px solid var(--border)", paddingTop: 4 }}>
                  {todos.map((td: any, i: number) => (
                    <div key={i} style={{
                      fontSize: 9,
                      color: td.status === "completed" ? "var(--accent)" :
                             td.status === "in_progress" ? "#4080ff" : "var(--fg-dim)",
                      padding: "1px 0",
                      textDecoration: td.status === "completed" ? "line-through" : "none",
                    }}>
                      {td.status === "completed" ? "✓" : td.status === "in_progress" ? "▶" : "○"} {td.content}
                    </div>
                  ))}
                </div>
              )}
            </div>
            );
          })
        )}
      </div>
    </div>
  );
}