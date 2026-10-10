/**
 * 添加 / 编辑时间块
 *
 * 对齐 Java 的 showAddTimeDialog（500×400）：
 *   日期（MM.dd，带「选择日期」）、时间段（早上/中午/晚上）、课时（1-16）、
 *   时间(分钟)（默认 60）、标签（可编辑下拉，来自已有标签）、内容（多行）
 *
 * 差异：Java 只有一个「确认」按钮且没有删除入口（编辑 = 先删旧再插新），
 * 这里在编辑态补一个「删除」，因为「删掉一条」是这个页面绕不开的操作。
 */

import { useEffect, useMemo, useState } from "react";
import { Field, RecordModal } from "./RecordModal";
import {
  guessTimeOfDay,
  nextClassHour,
  TIME_OF_DAY_ORDER,
  todayLabel,
  type RecordDoc,
  type TimeEntryTarget,
} from "../../../store/record-types";

export type TimeDialogState = {
  date: string;
  timeOfDay: string;
  classHour: number;
  minutes: number;
  label: string | null;
  content: string;
  /** 编辑已有条目时给出，用于「先删旧再插新」 */
  target?: TimeEntryTarget;
};

const CLASS_HOURS = Array.from({ length: 16 }, (_, i) => i + 1);

/** 从文档里收集已有标签，做标签输入框的候选 */
export function collectLabels(doc: RecordDoc): string[] {
  const set = new Set<string>();
  for (const day of doc.days) {
    for (const list of Object.values(day.times)) {
      for (const e of list) if (e.label) set.add(e.label);
    }
  }
  return [...set].sort();
}

export function collectKeys(doc: RecordDoc): string[] {
  const set = new Set<string>();
  for (const day of doc.days) for (const key of Object.keys(day.contents)) set.add(key);
  return [...set].sort();
}

/** 新建时间块时的默认值，课时取当天最大值 + 1（同 Java） */
export function newTimeDialogState(doc: RecordDoc, date?: string, timeOfDay?: string): TimeDialogState {
  const targetDate = date ?? todayLabel();
  return {
    date: targetDate,
    timeOfDay: timeOfDay ?? guessTimeOfDay(),
    classHour: nextClassHour(doc, targetDate),
    minutes: 60,
    label: null,
    content: "",
  };
}

const MM_DD_RE = /^\d{1,2}\.\d{1,2}$/;

export default function RecordTimeDialog({
  doc,
  state,
  onClose,
}: {
  doc: RecordDoc;
  state: TimeDialogState;
  onClose: () => void;
}) {
  const labels = useMemo(() => collectLabels(doc), [doc]);
  const [form, setForm] = useState<TimeDialogState>(state);
  const [minutesText, setMinutesText] = useState(String(state.minutes));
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
    const minutes = Number(minutesText);
    if (!Number.isFinite(minutes) || minutes <= 0) {
      setError("请输入有效的时间");
      return;
    }
    if (!form.content.trim()) {
      setError("请输入内容");
      return;
    }
    setBusy(true);
    try {
      await window.udash.recordUpsertEntry({
        kind: "time",
        target: form.target,
        value: {
          date,
          timeOfDay: form.timeOfDay,
          classHour: form.classHour,
          minutes,
          label: form.label,
          content: form.content.trim(),
        },
      });
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setBusy(false);
    }
  };

  const remove = async () => {
    if (!form.target) return;
    if (!window.confirm(`确定删除这条时间块吗？\n\n${form.content.slice(0, 60)}`)) return;
    setBusy(true);
    try {
      await window.udash.recordDeleteEntry({ kind: "time", target: form.target });
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setBusy(false);
    }
  };

  return (
    <RecordModal
      title={isEdit ? "编辑时间块" : "添加时间块"}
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
        <button
          className="learn-btn"
          onClick={() => setForm((f) => ({ ...f, date: todayLabel() }))}
          title="填入今天"
        >
          今天
        </button>
      </Field>

      <Field label="时间段:">
        <select
          className="learn-input"
          value={form.timeOfDay}
          onChange={(e) => setForm((f) => ({ ...f, timeOfDay: e.target.value }))}
        >
          {TIME_OF_DAY_ORDER.map((t) => (
            <option key={t} value={t}>
              {t}
            </option>
          ))}
        </select>
      </Field>

      <Field label="课时:">
        <select
          className="learn-input"
          value={form.classHour}
          onChange={(e) => setForm((f) => ({ ...f, classHour: Number(e.target.value) }))}
        >
          {CLASS_HOURS.map((h) => (
            <option key={h} value={h}>
              {h}
            </option>
          ))}
        </select>
      </Field>

      <Field label="时间(分钟):">
        <input
          className="learn-input"
          value={minutesText}
          onChange={(e) => setMinutesText(e.target.value)}
          inputMode="decimal"
        />
      </Field>

      <Field label="标签:">
        <input
          className="learn-input"
          list="record-label-options"
          value={form.label ?? ""}
          placeholder="可留空"
          onChange={(e) => setForm((f) => ({ ...f, label: e.target.value }))}
        />
        <datalist id="record-label-options">
          {labels.map((l) => (
            <option key={l} value={l} />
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

/** 从正文区的一行反推出时间块内容（供双击行打开编辑） */
export function parseTimeLineForEdit(line: string): {
  classHour: number;
  minutes: number;
  label: string | null;
  content: string;
} | null {
  const m = /(\d+)\[([^\]]*)\]/.exec(line);
  if (!m) return null;
  const classHour = Number(m[1]);
  const e = /(\d+(?:\.\d+)?)\(([^)]*)\)/.exec(m[2] ?? "");
  if (!e) return null;
  const minutes = Number(e[1]);
  const raw = (e[2] ?? "").trim();
  const colon = raw.indexOf(":");
  if (colon > 0) {
    return { classHour, minutes, label: raw.slice(0, colon).trim(), content: raw.slice(colon + 1).trim() };
  }
  return { classHour, minutes, label: null, content: raw };
}
