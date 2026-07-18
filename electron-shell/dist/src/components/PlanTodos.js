import { jsx as _jsx, jsxs as _jsxs } from "react/jsx-runtime";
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
export default function PlanTodos({ todos }) {
    const [collapsed, setCollapsed] = useState(false);
    if (todos.length === 0)
        return null;
    const completed = todos.filter((t) => t.status === "completed").length;
    const total = todos.length;
    const pct = total > 0 ? Math.round((completed / total) * 100) : 0;
    const statusIcon = (status) => {
        switch (status) {
            case "completed": return "✓";
            case "in_progress": return "⟳";
            case "cancelled": return "✗";
            default: return "○";
        }
    };
    return (_jsxs("div", { className: "plan-todos-container", children: [_jsxs("div", { className: "plan-todos-header", onClick: () => setCollapsed(!collapsed), children: [_jsx("span", { className: "plan-todos-toggle", children: collapsed ? "▸" : "▾" }), _jsx("span", { className: "plan-todos-title", children: "To-dos" }), _jsxs("span", { className: "plan-todos-count", children: [completed, "/", total] }), _jsx("div", { className: "plan-todos-progress", children: _jsx("div", { className: "plan-todos-progress-fill", style: { width: `${pct}%` } }) })] }), !collapsed && (_jsx("div", { className: "plan-todos-list", children: todos.map((todo) => {
                    const isActive = todo.status === "in_progress";
                    const isDone = todo.status === "completed";
                    const isCancelled = todo.status === "cancelled";
                    return (_jsxs("div", { className: `plan-todo-item${isActive ? " plan-todo-active" : ""}${isDone ? " plan-todo-done" : ""}${isCancelled ? " plan-todo-cancelled" : ""}`, children: [_jsx("span", { className: `plan-todo-check ${todo.status}`, children: statusIcon(todo.status) }), _jsx("span", { className: "plan-todo-content", children: todo.content }), todo.dependencies && todo.dependencies.length > 0 && (_jsxs("span", { className: "plan-todo-deps", children: ["deps: ", todo.dependencies.join(", ")] }))] }, todo.id));
                }) }))] }));
}
