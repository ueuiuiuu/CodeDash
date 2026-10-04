import { useT } from "../i18n";
import { useRef, useState, useCallback, useEffect, useMemo } from "react";
import Editor, { type OnMount } from "@monaco-editor/react";
import type { editor } from "monaco-editor";
import BrowserPanel from "./BrowserPanel";
import LearnDocHost from "./learn/LearnDocHost";
import { gitStore } from "../store/git";
import { editorStore } from "../store/editor";
import { isLearnDoc } from "../store/virtual-docs";

type Props = {
  openFiles: string[];
  activeFile: string | null;
  fileContents: Record<string, string>;
  /** 虚拟文档（learn://...）的标签标题 */
  tabTitles?: Record<string, string>;
  onSelectTab: (path: string) => void;
  onCloseTab: (path: string) => void;
  onAddToChat?: (display: string, fullMessage: string) => void;
  onEditWithAgent?: (text: string) => void;
  navigateBrowserTo?: string | null;
  onBrowserNavigated?: () => void;
};

interface SelectionInfo {
  text: string;
  startLine: number;
  endLine: number;
  top: number;
  left: number;
}

// 全局初始化 Monaco 主题（仅执行一次）
let themesInitialized = false;
function ensureThemes(monaco: any) {
  if (themesInitialized) return;
  themesInitialized = true;
  monaco.editor.defineTheme("udash-dark", {
    base: "vs-dark",
    inherit: true,
    rules: [],
    colors: {
      "editor.background": "#1e1e1e",
      "editor.foreground": "#cccccc",
      "editor.lineHighlightBackground": "#2d2d2d",
      "editorCursor.foreground": "#ffffff",
      "editor.selectionBackground": "#264f78",
    },
  });
  monaco.editor.defineTheme("udash-light", {
    base: "vs",
    inherit: true,
    rules: [],
    colors: {
      "editor.background": "#ffffff",
      "editor.foreground": "#333333",
      "editor.lineHighlightBackground": "#f3f3f3",
      "editorCursor.foreground": "#111111",
      "editor.selectionBackground": "#add6ff",
    },
  });
  monaco.editor.defineTheme("udash-yellow", {
    base: "vs",
    inherit: true,
    rules: [],
    colors: {
      "editor.background": "#f5f0dc",
      "editor.foreground": "#4a3f2f",
      "editor.lineHighlightBackground": "#ede4c8",
      "editorCursor.foreground": "#2a1f0f",
      "editor.selectionBackground": "#d4c080",
    },
  });
  monaco.editor.defineTheme("udash-green", {
    base: "vs",
    inherit: true,
    rules: [],
    colors: {
      "editor.background": "#e8f5e9",
      "editor.foreground": "#1b3a1b",
      "editor.lineHighlightBackground": "#c8e6c9",
      "editorCursor.foreground": "#0a1a0a",
      "editor.selectionBackground": "#a5d6a7",
    },
  });
}

export default function EditorPanel({
  openFiles,
  activeFile,
  fileContents,
  tabTitles,
  onSelectTab,
  onCloseTab,
  onAddToChat,
  onEditWithAgent,
  navigateBrowserTo,
  onBrowserNavigated,
}: Props) {
  const activeContent = activeFile ? fileContents[activeFile] ?? "" : "";
  /** 当前活动标签是否是 learn 虚拟文档（非磁盘路径） */
  const activeIsVirtual = isLearnDoc(activeFile);

  /** 标签显示名：虚拟文档用 tabTitles，真实文件取文件名 */
  const tabLabel = useCallback(
    (f: string) => tabTitles?.[f] ?? f.split(/[/\\]/).pop() ?? f,
    [tabTitles],
  );

  const editorRef = useRef<editor.IStandaloneCodeEditor | null>(null);
  const monacoRef = useRef<any>(null);
  const containerRef = useRef<HTMLDivElement>(null);

  // Selection state
  const [selection, setSelection] = useState<SelectionInfo | null>(null);

  // Edit-with-agent mode state
  const [editMode, setEditMode] = useState(false);
  const [editInstruction, setEditInstruction] = useState("");

  // Minimap preference
  const [minimapEnabled, setMinimapEnabled] = useState(
    () => localStorage.getItem("udash_minimap") !== "off"
  );

  // Split state
  const [splitMode, setSplitMode] = useState(false);
  const [rightFile, setRightFile] = useState<string | null>(null);

  // Browser tabs state
  type BrowserTab = { id: string; title: string; url?: string };
  const [browserTabs, setBrowserTabs] = useState<BrowserTab[]>([]);
  const [activeBrowserId, setActiveBrowserId] = useState<string | null>(null);
  const browserIdCounter = useRef(0);

  // When entering split mode, default right file to the next open file
  const nextFile = useMemo(() => {
    // 虚拟文档（learn://）不是磁盘文件，不能进分屏编辑器
    const realFiles = openFiles.filter((f) => !isLearnDoc(f));
    if (!activeFile || realFiles.length < 2 || isLearnDoc(activeFile)) return null;
    const idx = realFiles.indexOf(activeFile);
    if (idx < 0) return realFiles[0];
    return realFiles[(idx + 1) % realFiles.length];
  }, [activeFile, openFiles]);

  const handleToggleSplit = useCallback(() => {
    if (splitMode) {
      setSplitMode(false);
    } else {
      setSplitMode(true);
      setRightFile(nextFile);
      setActiveBrowserId(null);
    }
  }, [splitMode, nextFile]);

  const handleToggleBrowser = useCallback(() => {
    const id = `browser-${++browserIdCounter.current}`;
    setBrowserTabs((prev) => [...prev, { id, title: "Browser" }]);
    setActiveBrowserId(id);
    setSplitMode(false);
  }, []);

  const handleActivateBrowser = useCallback((id: string) => {
    setActiveBrowserId(id);
    setSplitMode(false);
  }, []);

  const handleCloseBrowser = useCallback(
    (id: string) => {
      setBrowserTabs((prev) => {
        const next = prev.filter((t) => t.id !== id);
        if (activeBrowserId === id) {
          setActiveBrowserId(next.length > 0 ? next[next.length - 1].id : null);
        }
        return next;
      });
    },
    [activeBrowserId],
  );

  const handleBrowserTitleChange = useCallback((id: string, title: string) => {
    setBrowserTabs((prev) =>
      prev.map((t) => (t.id === id ? { ...t, title } : t)),
    );
  }, []);

  // 外部导航到浏览器（Agent 使用 browser_navigate 工具时触发）
  useEffect(() => {
    if (!navigateBrowserTo) return;
    const id = `browser-${++browserIdCounter.current}`;
    setBrowserTabs((prev) => [...prev, { id, title: navigateBrowserTo.replace(/^https?:\/\//, "").split("/")[0], url: navigateBrowserTo }]);
    setActiveBrowserId(id);
    setSplitMode(false);
    onBrowserNavigated?.();
  }, [navigateBrowserTo]);

  // 监听设置面板对小地图开关的变更
  useEffect(() => {
    const handler = () => {
      setMinimapEnabled(localStorage.getItem("udash_minimap") !== "off");
    };
    window.addEventListener("udash-minimap-change", handler);
    return () => window.removeEventListener("udash-minimap-change", handler);
  }, []);

  const updateSelectionPosition = useCallback(() => {
    const ed = editorRef.current;
    if (!ed) return;

    const sel = ed.getSelection();
    if (!sel || sel.isEmpty()) {
      setSelection(null);
      setEditMode(false);
      return;
    }

    const model = ed.getModel();
    if (!model) return;

    const text = model.getValueInRange(sel);
    if (!text.trim()) {
      setSelection(null);
      setEditMode(false);
      return;
    }

    const pos = ed.getScrolledVisiblePosition(sel.getEndPosition());
    if (!pos) return;

    setSelection({
      text,
      startLine: sel.startLineNumber,
      endLine: sel.endLineNumber,
      top: pos.top,
      left: pos.left,
    });
  }, []);

  // Clear selection state when switching files
  useEffect(() => {
    setSelection(null);
    setEditMode(false);
    setEditInstruction("");
  }, [activeFile]);

  // 监听 app 主题变化，同步编辑器主题
  useEffect(() => {
    const syncTheme = () => {
      const m = monacoRef.current;
      if (!m) return;
      const appTheme = document.documentElement.getAttribute("data-theme") || "dark";
      const themeMap: Record<string, string> = {
        dark: "udash-dark",
        light: "udash-light",
        yellow: "udash-yellow",
        green: "udash-green",
      };
      m.editor.setTheme(themeMap[appTheme] || "udash-dark");
    };
    const observer = new MutationObserver(syncTheme);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    return () => observer.disconnect();
  }, []);

  // ── Git Gutter 行级装饰 ──
  const gitDecorationRef = useRef<string[]>([]);

  // ref 用于 handleMount 闭包中获取最新的 activeFile
  const activeFileRef = useRef(activeFile);
  activeFileRef.current = activeFile;

  // 自动保存 debounce
  const autoSaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // 守卫：程序式 setValue 时不触发 store 更新和写盘
  const isSettingValueRef = useRef(false);

  const handleEditorChange = useCallback((value: string | undefined) => {
    if (isSettingValueRef.current) return;

    const filePath = activeFileRef.current;
    if (!filePath || value === undefined) return;
    // learn:// 是虚拟文档，不是磁盘路径（正常也不会走到这里，因为虚拟文档渲染 LearnDocHost 而非 Monaco）
    if (isLearnDoc(filePath)) return;

    // 实时更新 store
    editorStore.updateFileContent(filePath, value);

    // 防抖 1 秒自动写盘
    if (autoSaveTimerRef.current) clearTimeout(autoSaveTimerRef.current);
    autoSaveTimerRef.current = setTimeout(() => {
      window.udash.fileWrite(filePath, value).catch(() => {});
    }, 1000);
  }, []);

  // 卸载时清理 auto-save timer
  useEffect(() => {
    return () => {
      if (autoSaveTimerRef.current) clearTimeout(autoSaveTimerRef.current);
    };
  }, []);

  useEffect(() => {
    // 注入 CSS
    const styleId = "udash-git-gutter-style";
    if (!document.getElementById(styleId)) {
      const style = document.createElement("style");
      style.id = styleId;
      style.textContent = `
        .git-added-gutter { background: rgba(34,197,94,0.2); width: 3px !important; margin-left: 3px; }
        .git-removed-gutter { background: rgba(239,68,68,0.2); width: 3px !important; margin-left: 3px; }
        .git-modified-gutter { background: rgba(59,130,246,0.2); width: 3px !important; margin-left: 3px; }
      `;
      document.head.appendChild(style);
    }
  }, []);

  // 当活动文件变更时，获取 git diff 并应用装饰（虚拟文档跳过）
  useEffect(() => {
    const ed = editorRef.current;
    const monaco = monacoRef.current;
    if (!ed || !monaco || !activeFile || isLearnDoc(activeFile)) return;

    let cancelled = false;

    gitStore.getFileDiffVsHead(activeFile).then((diffRaw) => {
      if (cancelled || !editorRef.current) return;

      const ed2 = editorRef.current;
      const oldIds = gitDecorationRef.current;
      const newDecos: editor.IModelDeltaDecoration[] = [];

      if (diffRaw.trim()) {
        // 解析 unified diff，获取新增/删除行的行号
        const lines = diffRaw.split("\n");
        let newLineNum = 0;
        for (const line of lines) {
          const hdr = line.match(/^@@ -\d+,?\d* \+(\d+),?\d* @@/);
          if (hdr) {
            newLineNum = Number(hdr[1]) - 1; // -1 因为循环会先加
            continue;
          }
          if (line.startsWith("---") || line.startsWith("+++")) continue;
          if (line.startsWith("+") && !line.startsWith("+++")) {
            newLineNum++;
            newDecos.push({
              range: new monaco.Range(newLineNum, 1, newLineNum, 1),
              options: {
                isWholeLine: true,
                linesDecorationsClassName: "git-added-gutter",
                overviewRuler: { color: "#22c55e", position: monaco.editor.OverviewRulerLane.Full },
              },
            });
          } else if (line.startsWith("-") && !line.startsWith("---")) {
            // 删除行在 diff 中显示，在当前文件中标记删除行之后的空位
          } else {
            newLineNum++;
          }
        }
      }

      gitDecorationRef.current = ed2.deltaDecorations(oldIds, newDecos);
    });

    return () => {
      cancelled = true;
      // 清理装饰
      if (editorRef.current && gitDecorationRef.current.length > 0) {
        editorRef.current.deltaDecorations(gitDecorationRef.current, []);
        gitDecorationRef.current = [];
      }
    };
  }, [activeFile, activeContent]);

  const handleMount: OnMount = (editorInstance, monaco) => {
    editorRef.current = editorInstance;
    monacoRef.current = monaco;

    // 设置初始内容（守卫避免触发 onChange / onDidChangeModelContent 的 store 更新）
    isSettingValueRef.current = true;
    editorInstance.setValue(activeContent);
    isSettingValueRef.current = false;

    ensureThemes(monaco);

    // 根据当前 data-theme 设置初始主题
    const appTheme = document.documentElement.getAttribute("data-theme") || "dark";
    const themeMap: Record<string, string> = {
      dark: "udash-dark",
      light: "udash-light",
      yellow: "udash-yellow",
      green: "udash-green",
    };
    monaco.editor.setTheme(themeMap[appTheme] || "udash-dark");

    const d1 = editorInstance.onDidChangeCursorSelection(() => {
      updateSelectionPosition();
    });

    const d2 = editorInstance.onDidScrollChange(() => {
      const ed = editorRef.current;
      if (!ed) return;
      const sel = ed.getSelection();
      if (!sel || sel.isEmpty()) return;
      const pos = ed.getScrolledVisiblePosition(sel.getEndPosition());
      if (!pos) return;
      setSelection((prev) =>
        prev ? { ...prev, top: pos.top, left: pos.left } : null,
      );
    });

    // 自动保存：监听模型内容变更，防抖 1 秒写盘
    const d3 = editorInstance.onDidChangeModelContent(() => {
      // 程序式 setValue 触发的变更跳过（避免文件切换时触发多余写盘）
      if (isSettingValueRef.current) return;

      const filePath = activeFileRef.current;
      if (!filePath) return;
      const content = editorInstance.getModel()?.getValue();
      if (content === undefined) return;

      // 实时更新 store
      editorStore.updateFileContent(filePath, content);

      // 防抖写盘
      if (autoSaveTimerRef.current) clearTimeout(autoSaveTimerRef.current);
      autoSaveTimerRef.current = setTimeout(() => {
        if (isLearnDoc(filePath)) return;
        window.udash.fileWrite(filePath, content).catch(() => {});
      }, 1000);
    });

    // Ctrl+S / Cmd+S 保存文件
    const saveCmd = editorInstance.addAction({
      id: "udash-save-file",
      label: "Save File",
      keybindings: [monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS],
      run: async () => {
        const filePath = activeFileRef.current;
        if (!filePath || isLearnDoc(filePath)) return;
        const content = editorInstance.getModel()?.getValue();
        if (content === undefined) return;

        try {
          await window.udash.fileWrite(filePath, content);
          editorStore.updateFileContent(filePath, content);
        } catch {
          // 写入失败静默处理
        }
      },
    });

    // 编辑器卸载时清理 ref，防止指向已 dispose 的实例
    return () => {
      d1.dispose();
      d2.dispose();
      saveCmd.dispose();
      editorRef.current = null;
    };
  };

  // "Add to Chat" — 用户看到精简标签，发给 Agent 的是完整内容
  const handleAddToChat = () => {
    if (!selection || !activeFile) return;
    const rangeStr =
      selection.startLine === selection.endLine
        ? `L${selection.startLine}`
        : `L${selection.startLine}-L${selection.endLine}`;
    const fileName = activeFile.split(/[/\\]/).pop() ?? activeFile;
    const lang = getLanguage(activeFile);
    // 用户看到的精简版
    const display = `[${fileName} ${rangeStr}]`;
    // 发给 Agent 的完整版（含路径、代码块）
    const full =
      `[${fileName}](${activeFile}) ${rangeStr}\n\n\`\`\`${lang !== "plaintext" ? lang : ""}\n${selection.text}\n\`\`\``;
    onAddToChat?.(display, full);
    setSelection(null);
  };

  // "Edit" — 展开为一行提问框，将选区上下文 + 用户指令发送给 Agent
  const handleStartEdit = () => {
    if (!selection || !activeFile) return;
    setEditInstruction("");
    setEditMode(true);
  };

  const handleSubmitEdit = () => {
    if (!selection || !activeFile || !editInstruction.trim()) return;
    const rangeStr =
      selection.startLine === selection.endLine
        ? `L${selection.startLine}`
        : `L${selection.startLine}-L${selection.endLine}`;
    const lang = getLanguage(activeFile);
    const msg =
      `[${activeFile.split(/[/\\]/).pop()}](${activeFile}) ${rangeStr}\n\n` +
      `当前内容:\n\`\`\`${lang !== "plaintext" ? lang : ""}\n${selection.text}\n\`\`\`\n\n` +
      `请进行以下修改: ${editInstruction}`;
    onEditWithAgent?.(msg);
    setEditMode(false);
    setSelection(null);
    setEditInstruction("");
  };

  const handleCancelEdit = () => {
    setEditMode(false);
    setEditInstruction("");
  };

  // Floating button position (above the end of selection)
  const actionStyle =
    selection && !editMode
      ? { top: selection.top - 28, left: selection.left + 8 }
      : { display: "none" as const };

  // Edit instruction box position
  const editStyle =
    selection && editMode
      ? { top: selection.top, left: selection.left + 8 }
      : { display: "none" as const };

  return (
    <div className="panel" style={{ display: "flex", flexDirection: "column" }}>
      {/* Tabs */}
      {(openFiles.length > 0 || browserTabs.length > 0) && (
        <div className="editor-tabs">
        {openFiles.map((f) => (
          <div
            key={f}
            className={`editor-tab ${isLearnDoc(f) ? "editor-tab-virtual" : ""} ${f === activeFile && activeBrowserId === null ? "active" : ""}`}
            onClick={() => { setActiveBrowserId(null); onSelectTab(f); }}
          >
            {tabLabel(f)}
            <button
              className="editor-tab-close"
              onClick={(e) => {
                e.stopPropagation();
                onCloseTab(f);
              }}
            >
              ×
            </button>
          </div>
        ))}
        {browserTabs.map((bt) => (
          <div
            key={bt.id}
            className={`editor-tab editor-tab-browser ${activeBrowserId === bt.id ? "active" : ""}`}
            onClick={() => { handleActivateBrowser(bt.id); }}
          >
            {bt.title}
            <button
              className="editor-tab-close"
              title="关闭此浏览器标签"
              onClick={(e) => {
                e.stopPropagation();
                handleCloseBrowser(bt.id);
              }}
            >
              ×
            </button>
          </div>
        ))}
        <div className="editor-tabs-spacer" />
        {openFiles.length > 0 && !activeIsVirtual && (
          <button
            className={`editor-tab-action${splitMode ? " active" : ""}`}
            onClick={handleToggleSplit}
            title="Split Right"
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <rect x="3" y="3" width="18" height="18" rx="2"/>
              <line x1="12" y1="3" x2="12" y2="21"/>
            </svg>
          </button>
        )}
        <button
          className={`editor-tab-action${activeBrowserId !== null ? " active" : ""}`}
          onClick={handleToggleBrowser}
          title="Browser"
        >
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <circle cx="12" cy="12" r="10"/>
            <line x1="2" y1="12" x2="22" y2="12"/>
            <path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z"/>
          </svg>
        </button>
      </div>
      )}

      <div style={{ flex: 1, display: "flex", flexDirection: "column", position: "relative", overflow: "hidden" }}>
        {browserTabs.map((bt) => (
          <div
            key={bt.id}
            style={{ display: activeBrowserId === bt.id ? "flex" : "none", flexDirection: "column", height: "100%" }}
          >
            <BrowserPanel
              initialUrl={bt.url}
              onTitleChange={(title) => handleBrowserTitleChange(bt.id, title)}
              onOpenTab={(url) => {
                const id = `browser-${++browserIdCounter.current}`;
                setBrowserTabs((prev) => [...prev, { id, title: url.replace(/^https?:\/\//, "").split("/")[0], url }]);
                setActiveBrowserId(id);
                setSplitMode(false);
              }}
            />
          </div>
        ))}
        {activeBrowserId === null && (
          activeFile ? (
        activeIsVirtual ? (
          <div style={{ flex: 1, display: "flex", flexDirection: "column", overflow: "hidden" }}>
            <LearnDocHost docKey={activeFile} />
          </div>
        ) : splitMode ? (
          <div className="editor-split-container">
            <div className="editor-split-left">
              <Editor
                key={`split-left-${activeFile}`}
                height="100%"
                language={getLanguage(activeFile)}
                theme="udash-dark"
                onMount={handleMount}
                onChange={handleEditorChange}
                options={{
                  readOnly: false,
                  minimap: { enabled: minimapEnabled, side: "right", showSlider: "always", scale: 1 },
                  overviewRulerBorder: false,
                  scrollbar: { vertical: minimapEnabled ? "hidden" : "auto", verticalScrollbarSize: 8 },
                  lineNumbers: "on",
                  scrollBeyondLastLine: false,
                  fontSize: 13,
                  fontFamily: "'Cascadia Code', 'Fira Code', monospace",
                  tabSize: 2,
                  wordWrap: "off",
                  automaticLayout: true,
                }}
              />
              {selection && !editMode && (
                <div className="sel-actions" style={actionStyle}>
                  <button className="sel-btn" onClick={handleAddToChat}>
                    Add to Chat
                  </button>
                  <button className="sel-btn" onClick={handleStartEdit}>
                    Edit
                  </button>
                </div>
              )}
              {selection && editMode && (
                <div className="sel-edit-box" style={editStyle}>
                  <div className="sel-edit-header">
                    Edit via Agent —{" "}
                    {selection.startLine === selection.endLine
                      ? `L${selection.startLine}`
                      : `L${selection.startLine}-L${selection.endLine}`}
                  </div>
                  <input
                    className="sel-edit-input"
                    value={editInstruction}
                    onChange={(e) => setEditInstruction(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") handleSubmitEdit();
                      if (e.key === "Escape") handleCancelEdit();
                    }}
                    placeholder="Describe the change you want..."
                    autoFocus
                  />
                  <div className="sel-edit-actions">
                    <button className="sel-btn sel-apply" onClick={handleSubmitEdit}>
                      Send
                    </button>
                    <button className="sel-btn sel-cancel" onClick={handleCancelEdit}>
                      Cancel
                    </button>
                  </div>
                </div>
              )}
            </div>
            <div className="editor-split-divider" />
            <div className="editor-split-right">
              {rightFile && !isLearnDoc(rightFile) ? (
                <Editor
                  key={`split-right-${rightFile}`}
                  height="100%"
                  language={getLanguage(rightFile)}
                  value={fileContents[rightFile] ?? ""}
                  theme="udash-dark"
                  options={{
                    readOnly: false,
                    minimap: { enabled: minimapEnabled, side: "right", showSlider: "always", scale: 1 },
                    overviewRulerBorder: false,
                    scrollbar: { vertical: minimapEnabled ? "hidden" : "auto", verticalScrollbarSize: 8 },
                    lineNumbers: "on",
                    scrollBeyondLastLine: false,
                    fontSize: 13,
                    fontFamily: "'Cascadia Code', 'Fira Code', monospace",
                    tabSize: 2,
                    wordWrap: "off",
                    automaticLayout: true,
                  }}
                />
              ) : (
                <div className="editor-split-empty">
                  Click a tab to open in split view
                </div>
              )}
            </div>
          </div>
        ) : (
          <div
            ref={containerRef}
            style={{ flex: 1, position: "relative", overflow: "hidden" }}
          >
            <Editor
              key={activeFile}
              height="100%"
              language={getLanguage(activeFile)}
              theme="udash-dark"
              onMount={handleMount}
              onChange={handleEditorChange}
              options={{
                readOnly: false,
                minimap: { enabled: minimapEnabled, side: "right", showSlider: "always", scale: 1 },
                overviewRulerBorder: false,
                scrollbar: { vertical: minimapEnabled ? "hidden" : "auto", verticalScrollbarSize: 8 },
                lineNumbers: "on",
                scrollBeyondLastLine: false,
                fontSize: 13,
                fontFamily: "'Cascadia Code', 'Fira Code', monospace",
                tabSize: 2,
                wordWrap: "off",
                automaticLayout: true,
              }}
            />
            {selection && !editMode && (
              <div className="sel-actions" style={actionStyle}>
                <button className="sel-btn" onClick={handleAddToChat}>
                  Add to Chat
                </button>
                <button className="sel-btn" onClick={handleStartEdit}>
                  Edit
                </button>
              </div>
            )}
            {selection && editMode && (
              <div className="sel-edit-box" style={editStyle}>
                <div className="sel-edit-header">
                  Edit via Agent —{" "}
                  {selection.startLine === selection.endLine
                    ? `L${selection.startLine}`
                    : `L${selection.startLine}-L${selection.endLine}`}
                </div>
                <input
                  className="sel-edit-input"
                  value={editInstruction}
                  onChange={(e) => setEditInstruction(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") handleSubmitEdit();
                    if (e.key === "Escape") handleCancelEdit();
                  }}
                  placeholder="Describe the change you want..."
                  autoFocus
                />
                <div className="sel-edit-actions">
                  <button className="sel-btn sel-apply" onClick={handleSubmitEdit}>
                    Send
                  </button>
                  <button className="sel-btn sel-cancel" onClick={handleCancelEdit}>
                    Cancel
                  </button>
                </div>
              </div>
            )}
          </div>
        )
      ) : (
        <div className="welcome">
          <svg className="welcome-logo-icon" width="80" height="80" viewBox="0 0 128 128">
            <defs>
              <clipPath id="welcomeWindowClip">
                <rect x="2" y="2" width="124" height="124" rx="16"/>
              </clipPath>
            </defs>
            {/* 标题栏（裁剪到窗口圆角内） */}
            <g clipPath="url(#welcomeWindowClip)">
              {/* 中间轻填充 */}
              <rect x="48" y="2" width="30" height="26" fill="currentColor" opacity="0.15"/>
              {/* 右边填充，延伸到边缘 */}
              <rect x="78" y="2" width="48" height="26" fill="currentColor" opacity="0.3"/>
            </g>
            {/* 窗口外框 */}
            <rect x="2" y="2" width="124" height="124" rx="16" fill="none" stroke="currentColor" strokeWidth="2" opacity="0.45"/>
            {/* 标题栏底部分割线 */}
            <line x1="2" y1="28" x2="126" y2="28" stroke="currentColor" strokeWidth="1.5" opacity="0.35"/>
            {/* cd 文字 */}
            <text x="64" y="82" fontFamily="'Courier New',monospace" fontSize="44" fontWeight="600" fill="currentColor" textAnchor="middle" opacity="0.5">cd</text>
            {/* 底部高亮线 */}
            <rect x="34" y="100" width="60" height="4" rx="2" fill="currentColor" opacity="0.3"/>
          </svg>
          <h2>CodeDash</h2>
          <p>从左侧文件树打开文件</p>
          <p style={{ fontSize: 12, marginTop: 16 }}>
            或在右侧聊天面板与 Agent 交互
          </p>
        </div>
      ))}
    </div>
    </div>
  );
}

function getLanguage(filePath: string): string {
  const ext = filePath.split(".").pop()?.toLowerCase();
  const map: Record<string, string> = {
    ts: "typescript",
    tsx: "typescript",
    js: "javascript",
    jsx: "javascript",
    json: "json",
    css: "css",
    html: "html",
    md: "markdown",
    py: "python",
    rs: "rust",
    go: "go",
    yaml: "yaml",
    yml: "yaml",
    xml: "xml",
    sql: "sql",
    sh: "shell",
    bash: "shell",
  };
  return map[ext ?? ""] ?? "plaintext";
}
