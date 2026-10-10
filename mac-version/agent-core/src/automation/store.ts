/**
 * Automation Store — 持久化 + 调度器
 *
 * 读写 {projectPath}/.udash/automations.json
 * 调度器通过 setInterval 检查到期任务
 */

import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import { hostRequest } from "../ipc/host-bridge.js";
import type {
  AutomationTask,
  AutomationStore,
  ChainTaskDraft,
  IntervalSchedule,
  Schedule,
} from "./types.js";

// ============ 调试日志 ============

function log(msg: string): void {
  process.stderr.write(msg);
  try { fs.appendFileSync("./debug-automation.log", msg); } catch {}
}

// ============ 文件路径 ============

function storePath(projectPath: string): string {
  // 使用 / 分隔，兼容跨平台
  const normalized = projectPath.replace(/\\/g, "/");
  return `${normalized}/.udash/automations.json`;
}

// ============ CRUD ============

async function readStore(projectPath: string): Promise<AutomationStore> {
  const filePath = storePath(projectPath);
  try {
    const result = (await hostRequest("file/read", { path: filePath })) as {
      content?: string;
    };
    if (result?.content) {
      return JSON.parse(result.content) as AutomationStore;
    }
  } catch {
    // 文件不存在或读取失败，返回空 store
  }
  return { tasks: [] };
}

async function writeStore(
  projectPath: string,
  store: AutomationStore,
): Promise<void> {
  const filePath = storePath(projectPath);
  await hostRequest("file/write", {
    path: filePath,
    content: JSON.stringify(store, null, 2),
  });
}

// ============ 公开 API ============

export async function listTasks(
  projectPath: string,
): Promise<AutomationTask[]> {
  const store = await readStore(projectPath);
  return store.tasks;
}

export async function saveTask(
  projectPath: string,
  task: AutomationTask,
): Promise<AutomationTask[]> {
  const store = await readStore(projectPath);
  const idx = store.tasks.findIndex((t) => t.id === task.id);
  if (idx >= 0) {
    store.tasks[idx] = task;
  } else {
    store.tasks.push(task);
  }
  await writeStore(projectPath, store);
  return store.tasks;
}

export async function deleteTask(
  projectPath: string,
  taskId: string,
): Promise<AutomationTask[]> {
  const store = await readStore(projectPath);
  store.tasks = store.tasks.filter((t) => t.id !== taskId);
  await writeStore(projectPath, store);
  return store.tasks;
}

export async function toggleTask(
  projectPath: string,
  taskId: string,
  enabled: boolean,
): Promise<AutomationTask[]> {
  const store = await readStore(projectPath);
  const task = store.tasks.find((t) => t.id === taskId);
  if (task) {
    task.enabled = enabled;
    if (!enabled) {
      task.nextRun = null;
    } else {
      task.nextRun = calcNextRun(task.schedule);
    }
    await writeStore(projectPath, store);
  }
  return store.tasks;
}

// ============ 调度计算 ============

export function calcNextRun(schedule: Schedule): string | null {
  const now = new Date();

  switch (schedule.mode) {
    case "once": {
      const dt = new Date(schedule.datetime);
      return dt > now ? dt.toISOString() : null;
    }
    case "daily": {
      // times: ["09:00", "14:00", "18:00"] — 返回今天/明天最近的未来时间
      const candidates: Date[] = [];
      for (const t of schedule.times) {
        const [h, m] = t.split(":").map(Number);
        const d = new Date(now);
        d.setHours(h, m, 0, 0);
        if (d <= now) d.setDate(d.getDate() + 1);
        candidates.push(d);
      }
      candidates.sort((a, b) => a.getTime() - b.getTime());
      return candidates[0]?.toISOString() ?? null;
    }
    case "weekly": {
      // days: [{ dayOfWeek: 1, time: "09:00" }, { dayOfWeek: 3, time: "14:00" }]
      const candidates: Date[] = [];
      for (const { dayOfWeek, time } of schedule.days) {
        const [h, m] = time.split(":").map(Number);
        const d = new Date(now);
        d.setHours(h, m, 0, 0);
        const currentDay = now.getDay();
        const daysUntil = (dayOfWeek - currentDay + 7) % 7;
        d.setDate(d.getDate() + daysUntil);
        if (d <= now) d.setDate(d.getDate() + 7);
        candidates.push(d);
      }
      candidates.sort((a, b) => a.getTime() - b.getTime());
      return candidates[0]?.toISOString() ?? null;
    }
    case "interval": {
      // 防御：确保 minutes 总是有效数字，默认 30 分钟
      let mins = Number((schedule as IntervalSchedule).minutes);
      if (!Number.isFinite(mins) || mins <= 0) mins = 30;
      const next = new Date(now.getTime() + mins * 60_000);
      console.log(`[scheduler] calcNextRun interval: minutes=${mins}, nextRun=${next.toISOString()}`);
      return next.toISOString();
    }
    default:
      return null;
  }
}

// ============ 调度器引擎 ============

let schedulerInterval: ReturnType<typeof setInterval> | null = null;
let schedulerProjectPath: string | null = null;
let schedulerCheckMs = 30_000; // 默认 30 秒
/** 外部回调：当任务到期时触发（可返回 Promise 以支持链式执行） */
let onTaskDue: ((task: AutomationTask) => void | Promise<void>) | null = null;
/** 防止 onTaskDue 执行期间调度器重入 */
let schedulerBusy = false;

export function setOnTaskDue(cb: (task: AutomationTask) => void | Promise<void>): void {
  onTaskDue = cb;
}

export function startScheduler(projectPath: string, checkIntervalSec?: number): void {
  stopScheduler();
  schedulerProjectPath = projectPath;
  schedulerCheckMs = (checkIntervalSec && checkIntervalSec > 0) ? checkIntervalSec * 1000 : 30_000;
  log(`[scheduler] started for ${projectPath}, checking every ${schedulerCheckMs / 1000}s\n`);
  schedulerInterval = setInterval(async () => {
    // 防止 onTaskDue 执行期间重入导致重复触发
    if (schedulerBusy) return;

    try {
      const store = await readStore(projectPath);
      const now = new Date();

      for (const task of store.tasks) {
        if (!task.enabled) continue;
        if (!task.nextRun) {
          const nr = calcNextRun(task.schedule);
          task.nextRun = nr;
          log(`[scheduler] task "${task.name}" missing nextRun, calculated: ${nr}\n`);
          continue;
        }

        const nextRunDate = new Date(task.nextRun);
        if (now >= nextRunDate) {
          // 任务到期
          log(`[scheduler] task "${task.name}" DUE, last nextRun=${task.nextRun}, mode=${task.schedule.mode}\n`);
          task.lastRun = now.toISOString();
          task.nextRun = calcNextRun(task.schedule);
          log(`[scheduler] task "${task.name}" new nextRun=${task.nextRun}\n`);
          // 单次任务执行后自动禁用
          if (task.schedule.mode === "once") {
            task.enabled = false;
            task.nextRun = null;
            log(`[scheduler] task "${task.name}" is once, disabled after run\n`);
          }
          await writeStore(projectPath, store);

          // 通知外部（await 以支持链式执行）
          if (onTaskDue) {
            schedulerBusy = true;
            try {
              log(`[scheduler] triggering onTaskDue for "${task.name}"\n`);
              await onTaskDue(task);
              log(`[scheduler] onTaskDue for "${task.name}" completed\n`);
            } finally {
              schedulerBusy = false;
            }
          } else {
            log(`[scheduler] onTaskDue callback is NULL — task "${task.name}" will NOT execute\n`);
          }
        }
      }
    } catch (err) {
      log(`[scheduler] check failed: ${err}\n`);
    }
  }, schedulerCheckMs);
}

export function stopScheduler(): void {
  if (schedulerInterval) {
    clearInterval(schedulerInterval);
    schedulerInterval = null;
  }
  schedulerProjectPath = null;
}

export function getSchedulerProject(): string | null {
  return schedulerProjectPath;
}

/** 获取调度器检查间隔（毫秒） */
export function getSchedulerCheckMs(): number {
  return schedulerCheckMs;
}

export function isSchedulerRunning(): boolean {
  return schedulerInterval !== null;
}

// ============ 工厂函数 ============

export function createTask(
  projectPath: string,
  name: string,
  schedule: Schedule,
  chainTasks: ChainTaskDraft[],
): AutomationTask {
  return {
    id: randomUUID(),
    name,
    schedule,
    chainTasks,
    enabled: true,
    projectPath,
    lastRun: null,
    nextRun: calcNextRun(schedule),
  };
}