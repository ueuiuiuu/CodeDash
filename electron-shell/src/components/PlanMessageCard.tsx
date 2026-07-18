/**
 * Plan 消息卡片组件
 *
 * 在聊天流中渲染 Plan 模式生成的结构化计划。
 * 直接解析 Markdown 文本中的 Plan 格式，渲染为可交互卡片。
 * 支持：
 *   - 步骤列表 + 勾选框
 *   - 风险标识 (low/medium/high)
 *   - 依赖信息
 *   - 进度条
 *   - "执行计划"按钮
 */

import { useState, useEffect } from "react";

// ---- Plan 解析类型 ----

export type PlanStep = {
  index: number;
  description: string;
  status: "pending" | "done" | "failed";
  deps: string[];
  risk: "low" | "medium" | "high";
};

export type PlanData = {
  title: string;
  objective: string;
  steps: PlanStep[];
  status: "draft" | "executing" | "completed" | "failed";
};

// ---- 正则 (与 agent-core 对齐) ----

const PLAN_TITLE_RE = /^#\s*Plan:\s*(.+)$/m;
const STEP_LINE_RE = /^-\s*\[([ x!])\]\s+(.+)$/gm;
const DEPS_RE = /\|\s*deps:\s*\[([^\]]*)\]\s*\|/;
const DEPS_RE_ALT = /\|\s*deps:\s*([^|]+)\s*\|/;
const RISK_RE = /\|\s*risk:\s*(low|medium|high)\s*\|/;

/** 剥离文本首尾的代码围栏（```lang ... ```），返回内部内容 */
function stripCodeFences(content: string): string {
  const trimmed = content.trim();
  const fenceMatch = trimmed.match(/^```[a-zA-Z]*\s*\n([\s\S]*?)\n\s*```\s*$/);
  if (fenceMatch) return fenceMatch[1];
  const fenceMatch2 = trimmed.match(/^```\s*\n([\s\S]*?)\n\s*```\s*$/);
  if (fenceMatch2) return fenceMatch2[1];
  return content;
}

/** 从 Markdown 文本解析 Plan */
export function parsePlanFromText(content: string): PlanData | null {
  if (!content) return null;
  const unwrapped = stripCodeFences(content);
  const titleMatch = unwrapped.match(PLAN_TITLE_RE);
  if (!titleMatch) return null;

  const title = titleMatch[1]?.trim() ?? "Untitled Plan";
  const objMatch = unwrapped.match(/##\s*Objective\s*\n([\s\S]*?)(?=\n##\s*Steps)/);
  const objective = objMatch?.[1]?.trim() ?? "";

  const steps: PlanStep[] = [];
  const stepRegex = new RegExp(STEP_LINE_RE.source, "gm");
  let match: RegExpExecArray | null;
  let index = 0;

  while ((match = stepRegex.exec(unwrapped)) !== null) {
    index++;
    const status: PlanStep["status"] =
      match[1] === "x" ? "done" : match[1] === "!" ? "failed" : "pending";
    const rawDescr = match[2].trim();

    let description = rawDescr;
    let deps: string[] = [];
    let risk: "low" | "medium" | "high" = "low";

    const riskMatch = description.match(RISK_RE);
    if (riskMatch) {
      risk = riskMatch[1] as "low" | "medium" | "high";
      description = description.replace(RISK_RE, "").trim();
    }

    const depsBracket = description.match(DEPS_RE);
    if (depsBracket) {
      deps = depsBracket[1].split(",").map((d) => d.trim()).filter(Boolean);
      description = description.replace(DEPS_RE, "").trim();
    } else {
      const depsAlt = description.match(DEPS_RE_ALT);
      if (depsAlt) {
        const raw = depsAlt[1].trim();
        if (raw.toLowerCase() !== "none" && raw !== "") {
          deps = raw.split(",").map((d) => d.trim()).filter(Boolean);
        }
        description = description.replace(DEPS_RE_ALT, "").trim();
      }
    }

    description = description.replace(/\|\s*$/g, "").trim();

    steps.push({ index, description, status, deps, risk });
  }

  if (steps.length === 0) return null;

  const allDone = steps.every((s) => s.status === "done");
  const anyFailed = steps.some((s) => s.status === "failed");
  const anyDone = steps.some((s) => s.status !== "pending");

  return {
    title,
    objective,
    steps,
    status: allDone ? "completed" : anyFailed ? "failed" : anyDone ? "executing" : "draft",
  };
}

/** 判断文本是否包含 Plan 结构 */
export function hasPlanStructure(content: string): boolean {
  if (!content) return false;
  const unwrapped = stripCodeFences(content);
  return PLAN_TITLE_RE.test(unwrapped) && /-\s*\[[ x!]\]/.test(unwrapped);
}

// ---- 风险颜色映射 ----

const RISK_COLORS: Record<string, { bg: string; text: string }> = {
  low: { bg: "#e8f5e9", text: "#2e7d32" },
  medium: { bg: "#fff3e0", text: "#e65100" },
  high: { bg: "#ffebee", text: "#c62828" },
};

const RISK_LABELS: Record<string, string> = {
  low: "低",
  medium: "中",
  high: "高",
};

// ---- 组件 Props ----

type Props = {
  plan: PlanData;
  onExecute?: (plan: PlanData) => void;
  executing?: boolean;
  explorationCollapsed?: boolean;
  onToggleExploration?: () => void;
};

export default function PlanMessageCard({ plan, onExecute, executing, explorationCollapsed, onToggleExploration }: Props) {
  const [expandedSteps, setExpandedSteps] = useState<Set<number>>(new Set());

  const total = plan.steps.length;
  const completed = plan.steps.filter((s) => s.status === "done").length;
  const failed = plan.steps.filter((s) => s.status === "failed").length;
  const progress = total > 0 ? Math.round((completed / total) * 100) : 0;

  const toggleStep = (index: number) => {
    setExpandedSteps((prev) => {
      const next = new Set(prev);
      if (next.has(index)) next.delete(index);
      else next.add(index);
      return next;
    });
  };

  const statusLabel = () => {
    if (plan.status === "completed") return "已完成";
    if (plan.status === "failed") return `${failed} 步失败`;
    if (plan.status === "executing") return `执行中 (${completed}/${total})`;
    return `${total} 个步骤`;
  };

  return (
    <div className="plan-card">
      {/* 思考过程收折栏 */}
      {onToggleExploration && (
        <div className="plan-exploration-header" onClick={onToggleExploration}>
          <span className="plan-exploration-toggle">{explorationCollapsed ? "▸" : "▾"}</span>
          <span className="plan-exploration-label">思考过程</span>
        </div>
      )}

      {/* 标题栏 */}
      <div className="plan-card-header">
        <div className="plan-card-title-row">
          <span className="plan-card-icon">{plan.status === "completed" ? "✅" : plan.status === "executing" ? "🔄" : "📋"}</span>
          <span className="plan-card-title">{plan.title}</span>
        </div>
        <div className="plan-card-status">
          {plan.status === "executing" && (
            <span className="plan-status-badge executing">{statusLabel()}</span>
          )}
          {plan.status === "completed" && (
            <span className="plan-status-badge completed">{statusLabel()}</span>
          )}
          {plan.status === "failed" && (
            <span className="plan-status-badge failed">{statusLabel()}</span>
          )}
          {plan.status === "draft" && (
            <span className="plan-status-badge draft">{statusLabel()}</span>
          )}
        </div>
      </div>

      {/* 进度条 (仅执行中/完成后显示) */}
      {(plan.status === "executing" || plan.status === "completed") && (
        <div className="plan-progress-bar">
          <div
            className="plan-progress-fill"
            style={{ width: `${progress}%` }}
          />
        </div>
      )}

      {/* 目标描述 */}
      {plan.objective && (
        <div className="plan-objective">
          {plan.objective}
        </div>
      )}

      {/* 步骤列表 */}
      <div className="plan-steps">
        {plan.steps.map((step) => {
          const isExpanded = expandedSteps.has(step.index);
          const riskColor = RISK_COLORS[step.risk] ?? RISK_COLORS.low;

          return (
            <div
              key={step.index}
              className={`plan-step ${step.status}`}
            >
              <div
                className="plan-step-header"
                onClick={() => toggleStep(step.index)}
              >
                {/* 状态图标 */}
                <span className="plan-step-check">
                  {step.status === "done" ? "☑" : step.status === "failed" ? "☒" : "☐"}
                </span>

                {/* 步骤描述 */}
                <span
                  className={`plan-step-desc ${step.status === "done" ? "done-text" : ""}`}
                >
                  {step.description}
                </span>

                {/* 风险标签 */}
                <span
                  className="plan-risk-badge"
                  style={{
                    backgroundColor: riskColor.bg,
                    color: riskColor.text,
                  }}
                >
                  {RISK_LABELS[step.risk]}
                </span>

                {/* 展开箭头 */}
                <span className="plan-step-toggle">
                  {isExpanded ? "▾" : "▸"}
                </span>
              </div>

              {/* 展开的依赖详情 */}
              {isExpanded && step.deps.length > 0 && (
                <div className="plan-step-deps">
                  <span className="deps-label">依赖：</span>
                  {step.deps.map((d, i) => (
                    <span key={i} className="deps-item">{d}</span>
                  ))}
                </div>
              )}
            </div>
          );
        })}
      </div>

      {/* 执行按钮 (仅草稿/待执行状态) */}
      {plan.status === "draft" && onExecute && (
        <div className="plan-card-actions">
          <button
            className="plan-execute-btn"
            onClick={() => onExecute?.(plan)}
            disabled={executing}
          >
            {executing ? "执行中..." : "▶ 执行计划"}
          </button>
        </div>
      )}

      {/* 完成提示 */}
      {plan.status === "completed" && (
        <div className="plan-complete-hint">
          全部步骤已完成
        </div>
      )}

      {plan.status === "failed" && (
        <div className="plan-failed-hint">
          部分步骤失败，请查看详情并手动处理
        </div>
      )}
    </div>
  );
}