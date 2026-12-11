import { useT } from "../i18n";
import { useState, useEffect, useRef, useCallback } from "react";
import { editorStore } from "../store/editor";
import MarkdownView from "./MarkdownView";

/** 可预览的文件扩展名 */
const PREVIEW_EXTS = new Set([".html", ".htm", ".md", ".markdown"]);

function isPreviewable(filePath: string): boolean {
  const lower = filePath.toLowerCase();
  for (const ext of PREVIEW_EXTS) {
    if (lower.endsWith(ext)) return true;
  }
  return false;
}

export default function PreviewPanel() {
  const t = useT();
  const [content, setContent] = useState<string>("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string>("");
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const loadedFileRef = useRef<string>("");
  const activeFile = editorStore.state.activeFile;

  const loadFile = useCallback(async (filePath: string) => {
    if (filePath === loadedFileRef.current) return;
    loadedFileRef.current = filePath;
    setError("");
    setLoading(true);
    setContent("");
    try {
      const r = await window.udash.fileRead(filePath);
      if (filePath !== loadedFileRef.current) return; // 文件已切换，抛弃
      if (r.content !== undefined) {
        setContent(r.content);
      } else {
        setError(r.error ?? "无法读取文件");
      }
    } catch (e) {
      if (filePath !== loadedFileRef.current) return;
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      if (filePath === loadedFileRef.current) setLoading(false);
    }
  }, []);

  /** 监听编辑器 activeFile 变化 */
  useEffect(() => {
    if (activeFile && isPreviewable(activeFile)) {
      loadFile(activeFile);
    } else if (!activeFile) {
      setContent("");
      setError("");
      loadedFileRef.current = "";
    }
    return editorStore.subscribe(() => {
      const next = editorStore.state.activeFile;
      if (next && next !== loadedFileRef.current && isPreviewable(next)) {
        loadFile(next);
      } else if (!next) {
        setContent("");
        setError("");
        loadedFileRef.current = "";
      }
    });
  }, [activeFile, loadFile]);

  /** HTML 通过 iframe 渲染 */
  useEffect(() => {
    if (!activeFile || loading || error || !content) return;
    const isHtml =
      activeFile.toLowerCase().endsWith(".html") ||
      activeFile.toLowerCase().endsWith(".htm");
    if (!isHtml || !iframeRef.current) return;

    const blob = new Blob([content], { type: "text/html" });
    const url = URL.createObjectURL(blob);
    iframeRef.current.src = url;
    return () => URL.revokeObjectURL(url);
  }, [activeFile, content, loading, error]);

  const isHtml =
    activeFile
      ? activeFile.toLowerCase().endsWith(".html") ||
        activeFile.toLowerCase().endsWith(".htm")
      : false;
  const isMd =
    activeFile
      ? activeFile.toLowerCase().endsWith(".md") ||
        activeFile.toLowerCase().endsWith(".markdown")
      : false;

  return (
    <div className="preview-panel">
      <div className="preview-toolbar">
        <span className="preview-file-path">
          {activeFile || t("preview.noFile")}
        </span>
      </div>

      <div className="preview-content">
        {!activeFile && (
          <div className="preview-empty">
            {t("preview.openFileHint")}
          </div>
        )}
        {activeFile && !isPreviewable(activeFile) && (
          <div className="preview-empty">
            {t("preview.notSupported")}
          </div>
        )}
        {activeFile && isPreviewable(activeFile) && loading && (
          <div className="preview-loading">Loading...</div>
        )}
        {activeFile && isPreviewable(activeFile) && error && (
          <div className="preview-error">{error}</div>
        )}
        {activeFile && isPreviewable(activeFile) && !loading && !error && content && (
          isHtml ? (
            <iframe
              ref={iframeRef}
              className="preview-iframe"
              sandbox="allow-scripts allow-same-origin"
              title="Preview"
            />
          ) : isMd ? (
            <div className="preview-markdown">
              <MarkdownView content={content} />
            </div>
          ) : null
        )}
      </div>
    </div>
  );
}