/**
 * Chain Manager — 多任务链式执行
 *
 * 持久化 chain_tasks.json 到 session 目录，
 * 提供任务的增删、推进、状态查询逻辑。
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { config } from "../config.js";
import { randomUUID } from "node:crypto";

export type ChainTask = {
  id: string;
  /** 任务点名称（简短标题） */
  name: string;
  /** 任务描述（发给 LLM 的提示） */
  description: string;
  /** 补充信息（先于任务描述发给 LLM，在 Plan 模式之前注入） */
  supplement?: string;
  status: "pending" | "in_progress" | "completed" | "failed";
};

export type ChainState = {
  tasks: ChainTask[];
  /** 当前执行到的索引，-1 表示未开始 */
  currentIndex: number;
};

function chainPath(sessionId: string): string {
  const dir = config.session.dir;
  const absDir = path.isAbsolute(dir) ? dir : path.resolve(dir);
  return path.join(absDir, `${sessionId}.chain.json`);
}

export function loadChain(sessionId: string): ChainState {
  try {
    const p = chainPath(sessionId);
    if (!fs.existsSync(p)) return { tasks: [], currentIndex: -1 };
    const raw = fs.readFileSync(p, "utf-8");
    const data = JSON.parse(raw) as ChainState;
    if (!data || !Array.isArray(data.tasks)) return { tasks: [], currentIndex: -1 };
    // 验证每个 task 的字段
    data.tasks = data.tasks.filter(
      (t: any) =>
        typeof t.id === "string" &&
        typeof t.name === "string" &&
        typeof t.description === "string" &&
        typeof t.status === "string" &&
        ["pending", "in_progress", "completed", "failed"].includes(t.status),
    );
    if (typeof data.currentIndex !== "number") data.currentIndex = -1;
    return data;
  } catch {
    return { tasks: [], currentIndex: -1 };
  }
}

export function saveChain(sessionId: string, state: ChainState): void {
  const p = chainPath(sessionId);
  const dir = path.dirname(p);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  fs.writeFileSync(p, JSON.stringify(state, null, 2), "utf-8");
}

/** 添加多个任务点到链队列（默认全部 pending，首个自动标记为 in_progress） */
export function addTasks(sessionId: string, tasks: Array<{ name: string; description: string; supplement?: string }>): ChainState {
  const state = loadChain(sessionId);
  const wasEmpty = state.tasks.length === 0;
  for (const t of tasks) {
    state.tasks.push({
      id: randomUUID(),
      name: t.name,
      description: t.description,
      supplement: t.supplement,
      status: "pending",
    });
  }
  if (state.currentIndex === -1 && state.tasks.length > 0) {
    state.currentIndex = 0;
  }
  // 若之前队列为空且现在有任务，将第一个标记为 in_progress
  if (wasEmpty && state.tasks.length > 0) {
    state.tasks[state.currentIndex].status = "in_progress";
  }
  saveChain(sessionId, state);
  return state;
}

/** 删除指定 id 的任务点 */
export function deleteTask(sessionId: string, taskId: string): ChainState {
  const state = loadChain(sessionId);
  const idx = state.tasks.findIndex((t) => t.id === taskId);
  if (idx < 0) return state;

  state.tasks.splice(idx, 1);

  // 调整 currentIndex
  if (state.tasks.length === 0) {
    state.currentIndex = -1;
  } else if (state.currentIndex >= state.tasks.length) {
    state.currentIndex = state.tasks.length - 1;
  }
  saveChain(sessionId, state);
  return state;
}

/** 重置链队列 */
export function clearChain(sessionId: string): void {
  saveChain(sessionId, { tasks: [], currentIndex: -1 });
}

/** 推进到下一个待处理任务，返回该任务或 null */
export function advance(sessionId: string): ChainTask | null {
  const state = loadChain(sessionId);
  // 标记当前完成的
  if (state.currentIndex >= 0 && state.currentIndex < state.tasks.length) {
    state.tasks[state.currentIndex].status = "completed";
  }
  // 查找下一个 pending 或 in_progress（兼容中断恢复场景）
  const nextIdx = state.tasks.findIndex(
    (t, i) => i > state.currentIndex && (t.status === "pending" || t.status === "in_progress"),
  );
  if (nextIdx < 0) {
    saveChain(sessionId, state);
    return null;
  }
  state.currentIndex = nextIdx;
  state.tasks[nextIdx].status = "in_progress";
  saveChain(sessionId, state);
  return state.tasks[nextIdx];
}

/** 获取当前任务 */
export function currentTask(sessionId: string): ChainTask | null {
  const state = loadChain(sessionId);
  if (state.currentIndex < 0 || state.currentIndex >= state.tasks.length) return null;
  return state.tasks[state.currentIndex];
}

/** 是否有待处理的任务（pending 或 in_progress） */
export function hasPending(sessionId: string): boolean {
  const state = loadChain(sessionId);
  return state.tasks.some((t) => t.status === "pending" || t.status === "in_progress");
}

/** 获取整个链队列的文本摘要（用于发给 LLM） */
export function chainSummary(sessionId: string): string {
  const state = loadChain(sessionId);
  if (state.tasks.length === 0) return "";
  const lines = ["[Chain 任务队列]"];
  for (let i = 0; i < state.tasks.length; i++) {
    const t = state.tasks[i];
    const marker =
      t.status === "completed" ? "[✓]"
      : t.status === "in_progress" ? "[▶]"
      : t.status === "failed" ? "[✗]"
      : "[ ]";
    lines.push(`  ${marker} ${i + 1}. ${t.name}: ${t.description}`);
    if (t.supplement) {
      lines.push(`      补充: ${t.supplement}`);
    }
  }
  return lines.join("\n");
}