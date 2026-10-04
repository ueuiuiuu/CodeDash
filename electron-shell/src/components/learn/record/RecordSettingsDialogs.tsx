/**
 * 便携记录的设置类弹窗
 *
 * 对应 Java 的：
 *   showStorageSettingsDialog  设置存储地址（主记录 / 语录 / 待办 / 热力图 四个路径）
 *   showQuoteSettingsDialog    设置语录（每行一条 + 存储路径）
 *
 * Java 另有两个入口这里**不再提供**：
 *   showColorSettingsDialog    设置颜色（背景/文字/按钮背景/按钮文字/高亮）
 *   showThemeSelectionDialog   切换风格（27 种 Swing LookAndFeel）
 * 理由：这两个是 Java 版自带一套皮肤用的，放进 CodeDash 会变成「界面里的小界面」——
 * 应用切到浅色/护眼主题时它不跟着变。现在页面配色一律走 CodeDash 的设计令牌。
 *
 * 另加了一个 Java 没有的入口：「导入 Java 版数据」—— 直接指向原 QuickRecorder 的
 * 快捷记录器.txt，并尽量把同目录/配置里写明的语录与待办文件一起接过来。
 */

import { useEffect, useState } from "react";
import { Field, RecordModal } from "./RecordModal";
import type { RecordConfig } from "../../../store/record-types";

/** 让主进程把配置 patch 落盘，并返回错误信息（null 表示成功） */
async function saveConfig(patch: Partial<RecordConfig>): Promise<string | null> {
  try {
    await window.udash.recordSaveConfig(patch);
    return null;
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
}

// ============================================================
// 设置存储地址
// ============================================================

export function RecordPathsDialog({ config, onClose }: { config: RecordConfig; onClose: () => void }) {
  const [form, setForm] = useState(config);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => setForm(config), [config]);

  const pickAux = async (kind: "quotes" | "todo" | "heatmap") => {
    const res = await window.udash.recordPickAuxFile(kind);
    if (!res.ok || !res.path) return;
    setForm((f) =>
      kind === "quotes"
        ? { ...f, quotesPath: res.path! }
        : kind === "todo"
          ? { ...f, todoPath: res.path! }
          : { ...f, heatmapPath: res.path! },
    );
  };

  const importJava = async () => {
    setBusy(true);
    try {
      const res = await window.udash.recordImportJava();
      if (!res.ok) return;
      const linked = res.linked ?? { quotes: null, todos: null, heatmap: null };
      const names: string[] = [];
      if (linked.quotes) names.push("语录");
      if (linked.todos) names.push("待办");
      if (linked.heatmap) names.push("热力图");
      setNotice(
        names.length > 0
          ? `已指向 ${res.path}，并接上同目录的${names.join(" / ")}文件。`
          : `已指向 ${res.path}（同目录未找到语录/待办/热力图文件）。`,
      );
    } finally {
      setBusy(false);
    }
  };

  const submit = async () => {
    setBusy(true);
    const err = await saveConfig({
      recordPath: form.recordPath,
      quotesPath: form.quotesPath,
      todoPath: form.todoPath,
      heatmapPath: form.heatmapPath,
    });
    setBusy(false);
    if (err) setError(err);
    else onClose();
  };

  return (
    <RecordModal
      title="设置存储地址"
      width={620}
      onClose={onClose}
      footer={
        <>
          <button
            className="learn-btn modal-footer-lead"
            onClick={importJava}
            disabled={busy}
            title="直接使用 Java 版 QuickRecorder 的数据文件"
          >
            导入 Java 版数据
          </button>
          <button className="learn-btn" onClick={onClose} disabled={busy}>
            取消
          </button>
          <button className="learn-btn primary" onClick={submit} disabled={busy}>
            确认
          </button>
        </>
      }
    >
      <div className="record-hint">设置所有文件的存储路径</div>

      <Field label="主记录文件路径:">
        <input className="learn-input" value={form.recordPath} onChange={(e) => setForm((f) => ({ ...f, recordPath: e.target.value }))} />
        <button
          className="learn-btn"
          onClick={async () => {
            const res = await window.udash.recordPickFile("open");
            if (res.ok && res.path) setForm((f) => ({ ...f, recordPath: res.path! }));
          }}
        >
          浏览
        </button>
      </Field>

      <Field label="语录存储文件路径:">
        <input className="learn-input" value={form.quotesPath} onChange={(e) => setForm((f) => ({ ...f, quotesPath: e.target.value }))} />
        <button className="learn-btn" onClick={() => pickAux("quotes")}>
          浏览
        </button>
      </Field>

      <Field label="待办事项文件路径:">
        <input className="learn-input" value={form.todoPath} onChange={(e) => setForm((f) => ({ ...f, todoPath: e.target.value }))} />
        <button className="learn-btn" onClick={() => pickAux("todo")}>
          浏览
        </button>
      </Field>

      <Field label="热力图文件路径:">
        <input className="learn-input" value={form.heatmapPath} onChange={(e) => setForm((f) => ({ ...f, heatmapPath: e.target.value }))} />
        <button className="learn-btn" onClick={() => pickAux("heatmap")}>
          浏览
        </button>
      </Field>

      {notice && <div className="record-notice">{notice}</div>}
      {error && <div className="record-error">{error}</div>}
    </RecordModal>
  );
}

// ============================================================
// 设置语录
// ============================================================

export function RecordQuotesDialog({
  config,
  quotes,
  onClose,
}: {
  config: RecordConfig;
  quotes: string[];
  onClose: () => void;
}) {
  const [text, setText] = useState(quotes.join("\n"));
  const [path, setPath] = useState(config.quotesPath);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => setText(quotes.join("\n")), [quotes]);
  useEffect(() => setPath(config.quotesPath), [config.quotesPath]);

  const submit = async () => {
    setBusy(true);
    try {
      const err = await saveConfig({ quotesPath: path });
      if (err) {
        setError(err);
        return;
      }
      await window.udash.recordSaveQuotes(
        text
          .split("\n")
          .map((l) => l.trim())
          .filter(Boolean),
      );
      onClose();
    } finally {
      setBusy(false);
    }
  };

  return (
    <RecordModal
      title="设置语录"
      width={600}
      onClose={onClose}
      footer={
        <>
          <button className="learn-btn" onClick={onClose} disabled={busy}>
            取消
          </button>
          <button className="learn-btn primary" onClick={submit} disabled={busy}>
            确认
          </button>
        </>
      }
    >
      <div className="record-hint">设置滚动语录（每行一条）</div>
      <textarea
        className="learn-textarea record-quotes-area"
        rows={10}
        value={text}
        onChange={(e) => setText(e.target.value)}
      />
      <Field label="存储路径:">
        <input className="learn-input" value={path} onChange={(e) => setPath(e.target.value)} />
        <button
          className="learn-btn"
          onClick={async () => {
            const res = await window.udash.recordPickAuxFile("quotes");
            if (res.ok && res.path) setPath(res.path);
          }}
        >
          浏览...
        </button>
      </Field>
      {error && <div className="record-error">{error}</div>}
    </RecordModal>
  );
}
