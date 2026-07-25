import { useCallback, useState } from "react";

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

type Props = {
  plan: PlanData;
  executing: boolean;
  collapsed: boolean;
  onToggleCollapse: () => void;
  onExecute: () => void;
  onOpenFile: () => void;
};

const RISK_COLORS: Record<string, { bg: string; text: string }> = {
  low: { bg: "rgba(76,175,80,0.10)", text: "#4caf50" },
  medium: { bg: "rgba(255,152,0,0.10)", text: "#ff9800" },
  high: { bg: "rgba(244,67,54,0.10)", text: "#f44336" },
};

const RISK_LABELS: Record<string, string> = {
  low: "低",
  medium: "中",
  high: "高",
};

const STATUS_ICONS: Record<string, string> = {
  pending: "\u25cb",      // \u25cb = ○ = ○
  in_progress: "\u27f3",  // \u27f3 = ⟳ = ⟳
  done: "\u2611",         // \u2611 = ☑ = ☑
  failed: "\u2612",       // \u2612 = ☒ = ☒
};

export default function PlanPanel({
  plan,
  executing,
  collapsed,
  onToggleCollapse,
  onExecute,
  onOpenFile,
}: Props) {
  const [expandedSteps, setExpandedSteps] = useState<Set<number>>(new Set());

  const total = plan.steps.length;
  const completed = plan.steps.filter((s) => s.status === "done").length;
  const progress = total > 0 ? Math.round((completed / total) * 100) : 0;

  const toggleStep = useCallback((idx: number) => {
    setExpandedSteps((prev) => {
      const next = new Set(prev);
      if (next.has(idx)) next.delete(idx);
      else next.add(idx);
      return next;
    });
  }, []);

  const getStatusIcon = (status: string) => STATUS_ICONS[status] ?? STATUS_ICONS.pending;
  const statusLabel = plan.status === "completed" ? "\u5df2\u5b8c\u6210"
    : plan.status === "failed" ? "\u5931\u8d25"
    : plan.status === "executing" ? "\u6267\u884c\u4e2d (" + completed + "/" + total + ")"
    : total + " \u4e2a\u6b65\u9aa4";
  const statusDotClass = "plan-panel__dot plan-panel__dot--" + plan.status;

  return (
    <div className={"plan-panel" + (collapsed ? " plan-panel--collapsed" : "")}>
      {/* Header */}
      <div className="plan-panel__header" onClick={onToggleCollapse}>
        <div className="plan-panel__header-left">
          <span className={statusDotClass} />
          <span className="plan-panel__title">{plan.title}</span>
        </div>
        <div className="plan-panel__header-right">
          <span className="plan-panel__status-label">{statusLabel}</span>
          <span className="plan-panel__toggle">{collapsed ? "\u25b8" : "\u25be"}</span>
        </div>
      </div>

      {/* Progress bar */}
      {(plan.status === "executing" || plan.status === "completed") && (
        <div className="plan-panel__progress">
          <div className="plan-panel__progress-fill" style={{ width: progress + "%" }} />
        </div>
      )}

      {/* Body */}
      {!collapsed && (
        <div className="plan-panel__body">
          {/* Objective */}
          {plan.objective && (
            <div className="plan-panel__objective">{plan.objective}</div>
          )}

          {/* Step list */}
          <div className="plan-panel__steps">
            {plan.steps.map((step) => {
              const isExpanded = expandedSteps.has(step.index);
              const rc = RISK_COLORS[step.risk] ?? RISK_COLORS.low;
              const statusClass = step.status === "in_progress" ? " plan-panel__step--active" : "";

              return (
                <div
                  key={step.index}
                  className={"plan-panel__step" + statusClass}
                >
                  <div
                    className="plan-panel__step-header"
                    onClick={() => toggleStep(step.index)}
                  >
                    <span className={"plan-panel__step-check plan-panel__step-check--" + step.status}>
                      {getStatusIcon(step.status)}
                    </span>
                    <span className={"plan-panel__step-desc" + (step.status === "done" ? " plan-panel__step-desc--done" : "")}>
                      {step.description}
                    </span>
                    <span
                      className="plan-panel__risk-badge"
                      style={{ background: rc.bg, color: rc.text }}
                    >
                      {RISK_LABELS[step.risk]}
                    </span>
                    <span className="plan-panel__step-toggle">{isExpanded ? "\u25be" : "\u25b8"}</span>
                  </div>

                  {/* Dependencies */}
                  {isExpanded && step.deps.length > 0 && (
                    <div className="plan-panel__step-deps">
                      {step.deps.map((dep, i) => (
                        <span key={i} className="plan-panel__dep-item">{dep}</span>
                      ))}
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          {/* Actions */}
          {(plan.status === "draft" || plan.status === "executing") && (
            <div className="plan-panel__actions">
              <button
                className="plan-panel__exec-btn"
                onClick={onExecute}
                disabled={executing}
              >
                {executing ? "\u6267\u884c\u4e2d..." : "\u25b6 \u6267\u884c\u8ba1\u5212"}
              </button>
              <button className="plan-panel__file-btn" onClick={onOpenFile}>
                \ud83d\udccb \u6253\u5f00\u6587\u4ef6
              </button>
            </div>
          )}

          {/* Status hints */}
          {plan.status === "completed" && (
            <div className="plan-panel__hint plan-panel__hint--done">
              \u2705 \u5168\u90e8\u6b65\u9aa4\u5df2\u5b8c\u6210
            </div>
          )}
          {plan.status === "failed" && (
            <div className="plan-panel__hint plan-panel__hint--failed">
              \u26a0\ufe0f \u90e8\u5206\u6b65\u9aa4\u5931\u8d25\uff0c\u8bf7\u67e5\u770b\u8be6\u60c5\u5e76\u624b\u52a8\u5904\u7406
            </div>
          )}
        </div>
      )}
    </div>
  );
}
