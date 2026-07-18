/**
 * Plan 文件解析与操作
 *
 * 格式规范 (Markdown):
 *   # Plan: {标题}
 *   ## Objective
 *   {目标描述}
 *   ## Steps
 *   - [ ] 步骤1描述 | deps: none | risk: low
 *   - [x] 步骤2描述 | deps: [步骤1] | risk: medium
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { config } from "../config.js";
import type { PlanFile, PlanStep } from "./types.js";

// ---- 正则模式 ----

/** 匹配标题行: # Plan: xxx */
const PLAN_TITLE_RE = /^#\s*Plan:\s*(.+)$/m;

/** 匹配步骤行: - [ ] 或 - [x] */
const STEP_LINE_RE = /^-\s*\[([ xX])\]\s+(.+)$/;

/** 从步骤行尾部提取 deps */
const DEPS_RE = /\|\s*deps:\s*\[([^\]]*)\]\s*\|/;
const DEPS_RE_ALT = /\|\s*deps:\s*([^|]+)\s*\|/;

/** 从步骤行尾部提取 risk */
const RISK_RE = /\|\s*risk:\s*(low|medium|high)\s*\|/;

// ---- 文件路径 ----

/** 获取 plan 文件路径 (返回绝对路径，解决与 workspace root 不同导致的 ReadFile/EditFile 找不到文件) */
export function getPlanPath(sessionId: string): string {
  const dir = config.session.dir;
  const absDir = path.isAbsolute(dir) ? dir : path.resolve(dir);
  return path.join(absDir, `${sessionId}.plan.md`);
}

// ---- 解析 ----

/** 单行文本是否包含 Plan 结构 (标题 + 步骤) */
export function isPlanContent(text: string): boolean {
  return PLAN_TITLE_RE.test(text) && STEP_LINE_RE.test(text);
}

/** 解析 plan.md 文件内容为 PlanFile */
export function parsePlanFile(content: string): PlanFile | null {
  if (!content || !isPlanContent(content)) return null;

  const titleMatch = content.match(PLAN_TITLE_RE);
  const title = titleMatch?.[1]?.trim() ?? "Untitled Plan";

  // 提取 Objective (在 ## Objective 和 ## Steps 之间)
  const objMatch = content.match(/##\s*Objective\s*\n([\s\S]*?)(?=\n##\s*Steps)/);
  const objective = objMatch?.[1]?.trim() ?? "";

  // 提取步骤
  const steps: PlanStep[] = [];
  const stepRegex = new RegExp(STEP_LINE_RE.source, "gm");
  let match: RegExpExecArray | null;
  let index = 0;

  while ((match = stepRegex.exec(content)) !== null) {
    index++;
    const checked = match[1] !== " ";
    const rawDescr = match[2].trim();

    // 提取 deps 和 risk，剩余为描述
    let description = rawDescr;
    let deps: string[] = [];
    let risk: "low" | "medium" | "high" = "low";

    // 提取 risk
    const riskMatch = description.match(RISK_RE);
    if (riskMatch) {
      risk = riskMatch[1] as "low" | "medium" | "high";
      description = description.replace(RISK_RE, "").trim();
    }

    // 提取 deps (方括号格式优先)
    const depsBracket = description.match(DEPS_RE);
    if (depsBracket) {
      deps = depsBracket[1]
        .split(",")
        .map((d) => d.trim())
        .filter(Boolean);
      description = description.replace(DEPS_RE, "").trim();
    } else {
      const depsAlt = description.match(DEPS_RE_ALT);
      if (depsAlt) {
        const raw = depsAlt[1].trim();
        if (raw.toLowerCase() === "none" || raw === "") {
          deps = [];
        } else {
          deps = raw.split(",").map((d) => d.trim()).filter(Boolean);
        }
        description = description.replace(DEPS_RE_ALT, "").trim();
      }
    }

    // 清理残留的 | 符号
    description = description.replace(/\|\s*$/g, "").trim();

    steps.push({
      index,
      description,
      status: checked ? "done" : "pending",
      deps,
      risk,
    });
  }

  const allDone = steps.length > 0 && steps.every((s) => s.status === "done");
  const anyFailed = steps.some((s) => s.status === "failed");
  const anyDone = steps.some((s) => s.status === "done");

  return {
    title,
    objective,
    steps,
    status: allDone ? "completed" : anyFailed ? "failed" : anyDone ? "executing" : "draft",
  };
}

/** 读取并解析 plan 文件 */
export function readPlanFile(sessionId: string): PlanFile | null {
  const filePath = getPlanPath(sessionId);
  if (!fs.existsSync(filePath)) return null;
  const content = fs.readFileSync(filePath, "utf-8");
  return parsePlanFile(content);
}

// ---- 写入 ----

/** 生成 plan markdown 内容 */
export function writePlanMarkdown(plan: PlanFile): string {
  const lines: string[] = [];
  lines.push(`# Plan: ${plan.title}`);
  lines.push("");
  lines.push("## Objective");
  lines.push(plan.objective || "(待补充)");
  lines.push("");
  lines.push("## Steps");
  for (const step of plan.steps) {
    const check = step.status === "done" ? "x" : " ";
    const depsPart = step.deps.length > 0 ? ` | deps: [${step.deps.join(", ")}]` : " | deps: none";
    const riskPart = ` | risk: ${step.risk}`;
    lines.push(`- [${check}] ${step.description}${depsPart}${riskPart}`);
  }
  lines.push("");
  return lines.join("\n");
}

/** 将 PlanFile 写入磁盘 */
export function savePlanFile(sessionId: string, plan: PlanFile): void {
  const filePath = getPlanPath(sessionId);
  const dir = path.dirname(filePath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  const content = writePlanMarkdown(plan);
  fs.writeFileSync(filePath, content, "utf-8");
}

// ---- 步骤操作 ----

/** 更新单个步骤状态，返回更新后的 PlanFile (不写盘) */
export function updateStepStatus(
  plan: PlanFile,
  stepIndex: number,
  status: "pending" | "done" | "failed",
): PlanFile {
  const updatedSteps = plan.steps.map((s) =>
    s.index === stepIndex ? { ...s, status } : s,
  );
  const allDone = updatedSteps.every((s) => s.status === "done");
  const anyFailed = updatedSteps.some((s) => s.status === "failed");

  return {
    ...plan,
    steps: updatedSteps,
    status: allDone ? "completed" : anyFailed ? "failed" : "executing",
  };
}

/** 获取下一个待执行步骤 (按 DAG，deps 全部满足的第一个) */
export function getNextPendingStep(plan: PlanFile): PlanStep | null {
  const doneDescriptions = new Set(
    plan.steps.filter((s) => s.status === "done").map((s) => s.description),
  );
  const pending = plan.steps.filter((s) => s.status === "pending");
  for (const step of pending) {
    if (step.deps.every((d) => doneDescriptions.has(d))) {
      return step;
    }
  }
  return null;
}

/** 获取所有 deps 已满足的待执行步骤 (用于并行调度) */
export function getReadySteps(plan: PlanFile): PlanStep[] {
  const doneDescriptions = new Set(
    plan.steps.filter((s) => s.status === "done").map((s) => s.description),
  );
  return plan.steps.filter(
    (s) =>
      s.status === "pending" &&
      s.deps.every((d) => doneDescriptions.has(d)),
  );
}

/** 检查 plan 文件是否存在 */
export function planFileExists(sessionId: string): boolean {
  return fs.existsSync(getPlanPath(sessionId));
}

/** 删除 plan 文件 */
export function deletePlanFile(sessionId: string): void {
  const filePath = getPlanPath(sessionId);
  if (fs.existsSync(filePath)) {
    fs.unlinkSync(filePath);
  }
}