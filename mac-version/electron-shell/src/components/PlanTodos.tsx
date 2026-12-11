/**
 * PlanTodos 组件
 *
 * 固定在输入框上方，显示 todo_write 工具管理的全局待办列表。
 * Cursor 风格：
 *   - 进度条 (已完成/总数)
 *   - 复选框 + 状态高亮
 *   - 折叠/展开
 *   - 当前执行项高亮 (in_progress 蓝色背景)
 */

import { useState } from "react";
import type { TodoItem } from "../store/agent";

type Props = {
  todos: TodoItem[];
};

export default function PlanTodos({ todos }: Props) {
  const [collapsed, setCollapsed] = useState(false);

  if (todos.length === 0) return null;

  const completed = todos.filter((t) => t.status === "completed").length;
  const total = todos.length;
  const pct = total > 0 ? Math.round((completed / total) * 100) : 0;

  const statusIcon = (status: string) => {
    switch (status) {
      case "completed": return "✓";
      case "in_progress": return "⟳";
      case "cancelled": return "✗";
      default: return "○";
    }
  };

  return (
    <div className="plan-todos-container">
      <div className="plan-todos-header">
        <div className="plan-todos-header-left" onClick={() => setCollapsed(!collapsed)}>
        <span className="plan-todos-toggle">{collapsed ? "▸" : "▾"}</span>
        <span className="plan-todos-badge">TODOS</span>
        <span className="plan-todos-count">{completed}/{total}</span>
        </div>
        <div className="plan-todos-progress">
          <div className="plan-todos-progress-fill" style={{ width: `${pct}%` }} />
        </div>
      </div>
      {!collapsed && (
        <div className="plan-todos-list">
          {todos.map((todo) => {
            const isActive = todo.status === "in_progress";
            const isDone = todo.status === "completed";
            const isCancelled = todo.status === "cancelled";
            return (
              <div
                key={todo.id}
                className={`plan-todo-item${isActive ? " plan-todo-active" : ""}${isDone ? " plan-todo-done" : ""}${isCancelled ? " plan-todo-cancelled" : ""}`}
              >
                <span className={`plan-todo-check ${todo.status}`}>
                  {statusIcon(todo.status)}
                </span>
                <span className="plan-todo-content">{todo.content}</span>
                {todo.dependencies && todo.dependencies.length > 0 && (
                  <span className="plan-todo-deps">
                    deps: {todo.dependencies.join(", ")}
                  </span>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
