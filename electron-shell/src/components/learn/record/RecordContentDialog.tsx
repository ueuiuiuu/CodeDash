/**
 * 添加 / 编辑内容块
 *
 * 对齐 Java 的 showAddContentDialog（500×300）：
 *   日期（MM.dd）、Key（可编辑下拉，来自已有 key）、内容（多行）
 * 同样补了一个「删除」按钮（Java 没有）。
 */

import { useEffect, useMemo, useState } from "react";
import { Field, RecordModal } from "./RecordModal";
import { todayLabel, type ContentTarget, type RecordDoc } from "../../../store/record-types";
import { collectKeys } from "./RecordTimeDialog";

export type ContentDialogState = {
  date: string;
  key: string;
  content: string;
  target?: ContentTarget;
};

export function newContentDialogState(doc: RecordDoc, date?: string, key?: string): ContentDialogState {
  void doc;
  return { date: date ?? todayLabel(), key: key ?? "", content: "" };
}

const MM_DD_RE = /^\d{1,2}\.\d{1,2}$/;

export default function RecordContentDialog({
  doc,
  state,
  onClose,
}: {
  doc: RecordDoc;
  state: ContentDialogState;
  onClose: () => void;
}) {
  const keys = useMemo(() => collectKeys(doc), [doc]);
  const [form, setForm] = useState<ContentDialogState>(state);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => setForm(state), [state]);

  const isEdit = Boolean(form.target);

  const submit = async () => {
    const date = form.date.trim();
    if (!MM_DD_RE.test(date)) {
      setError("日期格式不正确，请使用 MM.dd（例如 10.04）");
      return;
    }
    if (!form.key.trim()) {
      setError("请选择或输入Key");
      return;
    }
    if (!form.content.trim()) {
      setError("请输入内容");
      return;
    }
    setBusy(true);
    try {
      await window.udash.recordUpsertEntry({
        kind: "content",
        target: form.target,
        value: { date, key: form.key.trim(), content: form.content.trim() },
      });
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setBusy(false);
    }
  };

  const remove = async () => {
    if (!form.target) return;
    if (!window.confirm(`确定删除内容块「${form.target.key}」吗？`)) return;
    setBusy(true);
    try {
      await window.udash.recordDeleteEntry({ kind: "content", target: form.target });
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setBusy(false);
    }
  };

  return (
    <RecordModal
      title={isEdit ? "编辑内容块" : "添加内容块"}
      width={500}
      onClose={onClose}
      footer={
        <>
          {isEdit && (
            <button className="learn-btn danger modal-footer-lead" onClick={remove} disabled={busy}>
              删除
            </button>
          )}
          <button className="learn-btn" onClick={onClose} disabled={busy}>
            取消
          </button>
          <button className="learn-btn primary" onClick={submit} disabled={busy}>
            确认
          </button>
        </>
      }
    >
      <Field label="日期:">
        <input
          className="learn-input"
          value={form.date}
          placeholder="MM.dd"
          onChange={(e) => setForm((f) => ({ ...f, date: e.target.value }))}
        />
        <button className="learn-btn" onClick={() => setForm((f) => ({ ...f, date: todayLabel() }))}>
          今天
        </button>
      </Field>

      <Field label="Key:">
        <input
          className="learn-input"
          list="record-key-options"
          value={form.key}
          onChange={(e) => setForm((f) => ({ ...f, key: e.target.value }))}
        />
        <datalist id="record-key-options">
          {keys.map((k) => (
            <option key={k} value={k} />
          ))}
        </datalist>
      </Field>

      <Field label="内容:">
        <textarea
          className="learn-textarea"
          rows={4}
          value={form.content}
          onChange={(e) => setForm((f) => ({ ...f, content: e.target.value }))}
        />
      </Field>

      {error && <div className="record-error">{error}</div>}
    </RecordModal>
  );
}
