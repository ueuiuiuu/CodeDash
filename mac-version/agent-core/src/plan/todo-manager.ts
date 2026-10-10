/**
 * TodoManager
 *
 * 管理全局待办列表，与 todo_write 工具联动：
 *   - 内存状态 + 磁盘持久化 (todos.json)
 *   - 同步更新 plan.md 中的步骤状态
 *   - 支持 merge (增量) 和 replace (全量) 两种模式
 */

import type { TodoItem } from "./types.js";
import type { PlanFile } from "./types.js";
import { readPlanFile } from "./plan-file.js";
import { config } from "../config.js";
import * as fs from "node:fs";
import * as path from "node:path";

const MAX_TODOS = 20;

function todosPath(sessionId: string): string {
  const dir = config.session.dir;
  const absDir = path.isAbsolute(dir) ? dir : path.resolve(dir);
  return path.join(absDir, `${sessionId}.todos.json`);
}

/** 从磁盘加载 todos */
export function loadTodos(sessionId: string): TodoItem[] {
  try {
    const p = todosPath(sessionId);
    if (!fs.existsSync(p)) return [];
    const raw = fs.readFileSync(p, "utf-8");
    const items = JSON.parse(raw) as TodoItem[];
    if (!Array.isArray(items)) return [];
    return items.filter(
      (t) =>
        typeof t.id === "string" &&
        typeof t.content === "string" &&
        typeof t.status === "string" &&
        ["pending", "in_progress", "completed", "cancelled"].includes(t.status),
    );
  } catch {
    return [];
  }
}

/** 持久化 todos 到磁盘 */
export function saveTodos(sessionId: string, items: TodoItem[]): void {
  try {
    const p = todosPath(sessionId);
    const dir = path.dirname(p);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    fs.writeFileSync(p, JSON.stringify(items, null, 2), "utf-8");
  } catch (e) {
    console.error("[TodoManager] saveTodos failed:", e);
  }
}

/** 验证单条 todo */
function validateTodo(t: Partial<TodoItem>, index: number): string | null {
  if (!t.id || typeof t.id !== "string") return `todos[${index}].id must be a non-empty string`;
  if (!t.content || typeof t.content !== "string") return `todos[${index}].content must be a non-empty string`;
  if (!["pending", "in_progress", "completed", "cancelled"].includes(t.status ?? ""))
    return `todos[${index}].status must be one of: pending, in_progress, completed, cancelled`;
  return null;
}

/**
 * 更新 todo 列表
 *
 * @param sessionId - 会话 ID，用于持久化
 * @param incoming - 新传入的 todo 项
 * @param merge - true: 增量更新 (按 id 匹配); false: 全量替换
 * @returns 更新后的完整 todo 列表
 */
export function updateTodos(
  sessionId: string,
  incoming: Partial<TodoItem>[],
  merge: boolean,
): { todos: TodoItem[]; errors: string[] } {
  const errors: string[] = [];

  // 1. 验证
  for (let i = 0; i < incoming.length; i++) {
    const err = validateTodo(incoming[i], i);
    if (err) errors.push(err);
  }
  if (errors.length > 0) return { todos: loadTodos(sessionId), errors };

  // 2. 加载现有数据
  let current = loadTodos(sessionId);
  const cast = incoming as TodoItem[];

  // 3. 合并或替换
  if (merge) {
    const map = new Map(current.map((t) => [t.id, t]));
    for (const t of cast) {
      map.set(t.id, { ...(map.get(t.id) ?? { id: t.id, content: t.content, status: "pending" as const }), ...t });
    }
    current = Array.from(map.values());
  } else {
    current = cast;
  }

  // 4. 截断
  if (current.length > MAX_TODOS) {
    current = current.slice(0, MAX_TODOS);
  }

  // 5. 持久化
  saveTodos(sessionId, current);

  // 6. 同步更新 plan.md 步骤状态
  syncPlanSteps(sessionId, current);

  return { todos: current, errors: [] };
}

/**
 * 将 plan.md 步骤状态反向同步到 todos.json
 *
 * 场景：LLM 通过 EditFile 直接修改 plan.md 后，前端 Todo 面板需要感知到变更。
 * 本函数解析 plan.md → 生成 TodoItem[] → 合并现有 todos → 写回 todos.json。
 */
export function syncPlanToTodos(sessionId: string, plan: PlanFile): TodoItem[] {
  const existing = loadTodos(sessionId);
  const existingMap = new Map(existing.map((t) => [t.id, t]));

  const planTodos: TodoItem[] = plan.steps.map((step) => {
    const id = String(step.index);
    const status: TodoItem["status"] =
      step.status === "done" ? "completed" :
      step.status === "failed" ? "cancelled" :
      "pending";

    const existingItem = existingMap.get(id);
    return {
      id,
      content: step.description,
      status,
      dependencies: existingItem?.dependencies ?? [],
    };
  });

  // 保留 plan.md 中不存在的旧 todo（例如 LLM 手动追加的 todo_write 条目）
  const planIds = new Set(planTodos.map((t) => t.id));
  for (const t of existing) {
    if (!planIds.has(t.id)) {
      planTodos.push(t);
    }
  }

  saveTodos(sessionId, planTodos);
  return planTodos;
}

/** 将 todos 状态同步到 plan.md 的步骤 */
function syncPlanSteps(sessionId: string, todos: TodoItem[]): void {
  const plan = readPlanFile(sessionId);
  if (!plan) return;

  let modified = false;
  for (const todo of todos) {
    // 查找匹配的计划步骤 (根据描述模糊匹配)
    const stepIdx = plan.steps.findIndex(
      (s) => s.description === todo.content || s.description.toLowerCase() === todo.content.toLowerCase(),
    );
    if (stepIdx < 0) continue;

    const step = plan.steps[stepIdx];
    let newStatus: "pending" | "done" | "failed";
    if (todo.status === "completed") newStatus = "done";
    else if (todo.status === "cancelled") newStatus = "failed";
    else newStatus = "pending";

    if (step.status !== newStatus) {
      plan.steps[stepIdx] = { ...step, status: newStatus };
      modified = true;
    }
  }

  if (modified) {
    const allDone = plan.steps.every((s) => s.status === "done");
    const anyFailed = plan.steps.some((s) => s.status === "failed");
    const updatedPlan = { ...plan, status: allDone ? "completed" as const : anyFailed ? "failed" as const : "executing" as const };
    savePlanToDisk(sessionId, updatedPlan);
  }
}

/** 写回 plan.md 到磁盘 */
function savePlanToDisk(sessionId: string, plan: PlanFile): void {
  const lines: string[] = [];
  lines.push(`# Plan: ${plan.title}`);
  lines.push("");
  lines.push("## Objective");
  lines.push(plan.objective);
  lines.push("");
  lines.push("## Steps");
  for (const step of plan.steps) {
    const check = step.status === "done" ? "x" : " ";
    const deps = step.deps.length > 0 ? ` | deps: [${step.deps.join(", ")}]` : "";
    const risk = ` | risk: ${step.risk}`;
    lines.push(`- [${check}] ${step.description}${deps}${risk}`);
  }
  const content = lines.join("\n") + "\n";
  try {
    fs.writeFileSync(path.join(path.resolve(config.session.dir), `${sessionId}.plan.md`), content, "utf-8");
  } catch (e) {
    console.error("[TodoManager] savePlanToDisk failed:", e);
  }
}
