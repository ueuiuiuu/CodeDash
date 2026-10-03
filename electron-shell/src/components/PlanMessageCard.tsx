import { useT, t } from "../i18n";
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
 *   - 步骤呼吸灯动画（in_progress / activeStepIndex）
 */

import { useState } from "react";

// ---- Plan 解析类型 ----

export type PlanStep = {
  index: number;
  description: string;
  status: "pending" | "done" | "failed" | "in_progress";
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
  low: { bg: "rgba(76,175,80,0.10)", text: "#4caf50" },
  medium: { bg: "rgba(255,152,0,0.10)", text: "#ff9800" },
  high: { bg: "rgba(244,67,54,0.10)", text: "#f44336" },
};

function getRiskLabel(risk: string): string {
  switch (risk) {
    case "low": return t("plan.risk.low");
    case "medium": return t("plan.risk.medium");
    case "high": return t("plan.risk.high");
    default: return risk;
  }
}

// ---- 组件 Props ----

type Props = {
  plan: PlanData;
  onExecute?: (plan: PlanData) => void;
  executing?: boolean;
  /** Remote-computed active step index (1-based). When set, that step shows a pulse glow. */
  activeStepIndex?: number | null;
  explorationCollapsed?: boolean;
  onToggleExploration?: () => void;
};

function getStepIcon(step: PlanStep, isActive: boolean): string {
  if (step.status === "done") return "✓";
  if (step.status === "failed") return "✗";
  if (isActive) return "⟳";
  return "○";
}

function getStepStatusClass(step: PlanStep, isActive: boolean): string {
  if (step.status === "done") return " done";
  if (step.status === "failed") return " failed";
  if (isActive) return " in-progress";
  return "";
}

export default function PlanMessageCard({
  plan, onExecute, executing, activeStepIndex,
  explorationCollapsed, onToggleExploration,
}: Props) {
  const t = useT();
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
    if (plan.status === "completed") return t("plan.completed");
    if (plan.status === "failed") return `${failed} 步失败`;
    if (plan.status === "executing") return `执行中 (${completed}/${total})`;
    return `${total} 个步骤`;
  };

  return (
    <div className={`plan-card${plan.status === "executing" ? " plan-card--executing" : ""}`}>
      {/* PLAN 标签 */}
      <div className={`plan-card-badge plan-card-badge--${plan.status}`}>
        <span className="plan-card-badge-text">PLAN</span>
        <span className="plan-card-badge-status">{statusLabel()}</span>
      </div>

      {/* 思考过程收折栏 */}
      {onToggleExploration && (
        <div className="plan-exploration-header" onClick={onToggleExploration}>
          <span className="plan-exploration-toggle">{explorationCollapsed ? "▸" : "▾"}</span>
          <span className="plan-exploration-label">{t("plan.thoughtProcess")}</span>
        </div>
      )}

      {/* 标题栏 */}
      <div className="plan-card-header">
        <div className="plan-card-title-row">
          <span className="plan-card-title">{plan.title}</span>
        </div>
      </div>

      {/* 进度条 — 始终显示 */}
      <div className={`plan-progress-bar${plan.status === "draft" ? " plan-progress-bar--dim" : ""}`}>
        <div
          className={`plan-progress-fill${plan.status === "executing" ? " plan-progress-fill--animated" : ""}`}
          style={{ width: `${progress}%` }}
        />
      </div>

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
          const isActive = activeStepIndex === step.index || step.status === "in_progress";

          return (
            <div
              key={step.index}
              className={`plan-step${getStepStatusClass(step, isActive)}${isActive ? " plan-step--active" : ""}`}
            >
              <div
                className="plan-step-header"
                onClick={() => toggleStep(step.index)}
              >
                {/* 状态图标 */}
                <span className={`plan-step-index${getStepStatusClass(step, isActive)}${isActive ? " plan-step-index--pulse" : ""}`}>
                  {step.status === "done" ? "✓" : step.status === "failed" ? "✗" : isActive ? "⟳" : step.index}
                </span>

                {/* 步骤描述 */}
                <span
                  className={`plan-step-desc${step.status === "done" ? " done-text" : ""}${isActive ? " step-text--active" : ""}`}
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
                  {getRiskLabel(step.risk)}
                </span>

                {/* 展开箭头 */}
                <span className="plan-step-toggle">
                  {isExpanded ? "▾" : "▸"}
                </span>
              </div>

              {/* 展开的依赖详情 */}
              {isExpanded && step.deps.length > 0 && (
                <div className="plan-step-deps">
                  <span className="deps-label">{t("plan.dependencies")}</span>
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
            {executing ? (
              <span className="plan-btn-loading">
                <span className="plan-btn-spinner" /> 执行中...
              </span>
            ) : (
              <>
                <svg className="plan-btn-icon" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                  <polygon points="5,3 19,12 5,21 5,3" />
                </svg>
                执行计划
              </>
            )}
          </button>
        </div>
      )}

      {/* 完成提示 */}
      {plan.status === "completed" && (
        <div className="plan-card-footer plan-card-footer--success">
          <span>✓</span> {t("plan.allCompleted")}
        </div>
      )}

      {plan.status === "failed" && (
        <div className="plan-card-footer plan-card-footer--error">
          <span>✗</span> {t("plan.someFailed")}
        </div>
      )}
    </div>
  );
}
