/**
 * todo_write 工具
 *
 * 管理 Plan 模式下的全局待办列表 (todos)。
 * 与 Cursor 的 todo_write 行为对齐：
 *   - merge: true → 增量更新指定项
 *   - merge: false → 全量替换整个列表
 *   - 最多 20 项，每项需 id/content/status
 */

import type { ToolDef } from "../../types.js";
import { updateTodos, loadTodos } from "../../plan/todo-manager.js";

const TODO_PARAMS_SCHEMA = {
  type: "object" as const,
  properties: {
    merge: {
      type: "boolean" as const,
      description:
        "是否增量更新: true=只更新指定的项(按id匹配), false=全量替换整个列表。首次创建使用false,后续状态变更使用true。",
    },
    todos: {
      type: "string" as const,
      description:
        '待办项JSON数组字符串。每项: {"id":"唯一标识","content":"内容描述","status":"pending|in_progress|completed|cancelled"}。最多20项。',
    },
  },
  required: ["merge", "todos"] as string[],
};

export function createTodoWriteTool(getSessionId: () => string): ToolDef {
  return {
    name: "todo_write",
    description:
      "管理全局待办任务列表。首次使用merge=false创建完整列表，后续用merge=true更新单项状态。每完成或开始一个任务时立即更新对应项的状态。",
    parameters: TODO_PARAMS_SCHEMA,
    requiresApproval: false,
    execute: async (args: Record<string, unknown>) => {
      const sid = getSessionId();
      const merge = Boolean(args.merge);
      let todosArray: Partial<import("../../plan/types.js").TodoItem>[];

      try {
        const parsed =
          typeof args.todos === "string" ? JSON.parse(args.todos as string) : args.todos;
        todosArray = (Array.isArray(parsed) ? parsed : []) as Partial<import("../../plan/types.js").TodoItem>[];
      } catch {
        return { success: false, output: "", error: "todos must be a valid JSON array string" };
      }

      const result = updateTodos(sid, todosArray, merge);

      if (result.errors.length > 0) {
        return { success: false, output: "", error: result.errors.join("; ") };
      }

      const current = loadTodos(sid);
      const done = current.filter((t) => t.status === "completed").length;
      const total = current.length;

      return {
        success: true,
        output: `已更新待办列表 (${done}/${total} 完成):\n${current
          .map((t) => `  - [${t.status === "completed" ? "x" : " "}] ${t.content}`)
          .join("\n")}`,
      };
    },
  };
}
