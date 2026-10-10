/**
 * 待办区（正文下方的固定高度面板）+ 待办对话框
 *
 * 对齐 Java 的 todoPanel：
 *   顶部一排三个等宽按钮「添加待办 / 修改选中 / 删除选中」
 *   中间是列表，每行 `序号. 内容（截止日）- 状态`，点击整行选中
 *   底部居中显示最近一个未逾期截止日的剩余天数
 *
 * 差异：Java 用的是一个不可编辑但可选中的 JTextArea（靠文本解析序号），
 * 这里改成真正的行列表 —— 显示格式与操作方式不变，选中不再依赖文本解析。
 * 另外 Java 的待办输入框（todoContentField/todoDateField）从未被加入容器、
 * 界面上看不到，这里只保留对话框这条正式入口。
 */

import { useEffect, useState } from "react";
import { Field, RecordModal } from "./RecordModal";
import {
  nearestDeadline,
  todoStatus,
  todayIso,
  isValidDeadline,
  type TodoItem,
} from "../../../store/record-types";

export default function RecordTodoPanel({
  todos,
  selected,
  onSelect,
}: {
  todos: TodoItem[];
  selected: number;
  onSelect: (index: number) => void;
}) {
  const [dialog, setDialog] = useState<{ index: number; value: TodoItem } | null>(null);
  const [error, setError] = useState<string | null>(null);

  const nearest = nearestDeadline(todos);

  const openAdd = () => {
    setError(null);
    setDialog({ index: -1, value: { content: "", deadline: todayIso() } });
  };

  const openEdit = () => {
    if (selected < 0 || selected >= todos.length) {
      setError("请先选中一个待办事项");
      return;
    }
    setError(null);
    setDialog({ index: selected, value: { ...todos[selected] } });
  };

  const removeSelected = async () => {
    if (selected < 0 || selected >= todos.length) {
      setError("请先选中一个待办事项");
      return;
    }
    if (!window.confirm("确定要删除选中的待办事项吗？")) return;
    await window.udash.recordDeleteTodo(selected);
    onSelect(-1);
    setError(null);
  };

  return (
    <div className="record-todo">
      <div className="record-todo-buttons">
        <button className="learn-btn" onClick={openAdd}>
          添加待办
        </button>
        <button className="learn-btn" onClick={openEdit}>
          修改选中
        </button>
        <button className="learn-btn danger" onClick={removeSelected}>
          删除选中
        </button>
      </div>

      <div className="record-todo-list">
        {todos.length === 0 ? (
          <div className="record-todo-empty">没有待办事项</div>
        ) : (
          todos.map((t, i) => (
            <div
              key={`${t.content}-${t.deadline}-${i}`}
              className={`record-todo-row ${selected === i ? "selected" : ""}`}
              onClick={() => onSelect(selected === i ? -1 : i)}
            >
              {`${i + 1}. ${t.content}（${t.deadline}）- ${todoStatus(t.deadline)}`}
            </div>
          ))
        )}
      </div>

      <div className="record-todo-days">
        {todos.length === 0
          ? "没有待办事项"
          : nearest
            ? `距离最近截止日期（${nearest.deadline}）剩余：${nearest.days} 天`
            : "所有待办事项都已逾期"}
        {error && <span className="record-error-inline">　{error}</span>}
      </div>

      {dialog && (
        <TodoDialog
          index={dialog.index}
          value={dialog.value}
          onClose={() => setDialog(null)}
        />
      )}
    </div>
  );
}

function TodoDialog({
  index,
  value,
  onClose,
}: {
  index: number;
  value: TodoItem;
  onClose: () => void;
}) {
  const [form, setForm] = useState<TodoItem>(value);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const isEdit = index >= 0;

  useEffect(() => setForm(value), [value]);

  const submit = async () => {
    if (!isValidDeadline(form.deadline)) {
      setError(`日期格式不正确: ${form.deadline}\n请使用格式：yyyy-MM-dd`);
      return;
    }
    if (!form.content.trim()) {
      setError("请输入待办内容");
      return;
    }
    setBusy(true);
    try {
      await window.udash.recordUpsertTodo({
        index: isEdit ? index : undefined,
        value: { content: form.content.trim(), deadline: form.deadline.trim() },
      });
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setBusy(false);
    }
  };

  return (
    <RecordModal
      title={isEdit ? "修改待办事项" : "添加待办事项"}
      width={400}
      onClose={onClose}
      footer={
        <>
          <button className="learn-btn" onClick={onClose} disabled={busy}>
            取消
          </button>
          <button className="learn-btn primary" onClick={submit} disabled={busy}>
            {isEdit ? "确认修改" : "确认添加"}
          </button>
        </>
      }
    >
      <Field label="待办内容：">
        <input
          className="learn-input"
          value={form.content}
          onChange={(e) => setForm((f) => ({ ...f, content: e.target.value }))}
        />
      </Field>
      <Field label="截止日期：">
        <input
          className="learn-input"
          value={form.deadline}
          placeholder="yyyy-MM-dd"
          onChange={(e) => setForm((f) => ({ ...f, deadline: e.target.value }))}
        />
      </Field>
      {error && <div className="record-error">{error}</div>}
    </RecordModal>
  );
}
