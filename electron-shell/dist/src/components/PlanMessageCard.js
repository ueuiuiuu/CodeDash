import { jsx as _jsx, jsxs as _jsxs } from "react/jsx-runtime";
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
import { useState } from "react";
// ---- 正则 (与 agent-core 对齐) ----
const PLAN_TITLE_RE = /^#\s*Plan:\s*(.+)$/m;
const STEP_LINE_RE = /^-\s*\[([ x!])\]\s+(.+)$/gm;
const DEPS_RE = /\|\s*deps:\s*\[([^\]]*)\]\s*\|/;
const DEPS_RE_ALT = /\|\s*deps:\s*([^|]+)\s*\|/;
const RISK_RE = /\|\s*risk:\s*(low|medium|high)\s*\|/;
/** 剥离文本首尾的代码围栏（```lang ... ```），返回内部内容 */
function stripCodeFences(content) {
    const trimmed = content.trim();
    const fenceMatch = trimmed.match(/^```[a-zA-Z]*\s*\n([\s\S]*?)\n\s*```\s*$/);
    if (fenceMatch)
        return fenceMatch[1];
    const fenceMatch2 = trimmed.match(/^```\s*\n([\s\S]*?)\n\s*```\s*$/);
    if (fenceMatch2)
        return fenceMatch2[1];
    return content;
}
/** 从 Markdown 文本解析 Plan */
export function parsePlanFromText(content) {
    if (!content)
        return null;
    const unwrapped = stripCodeFences(content);
    const titleMatch = unwrapped.match(PLAN_TITLE_RE);
    if (!titleMatch)
        return null;
    const title = titleMatch[1]?.trim() ?? "Untitled Plan";
    const objMatch = unwrapped.match(/##\s*Objective\s*\n([\s\S]*?)(?=\n##\s*Steps)/);
    const objective = objMatch?.[1]?.trim() ?? "";
    const steps = [];
    const stepRegex = new RegExp(STEP_LINE_RE.source, "gm");
    let match;
    let index = 0;
    while ((match = stepRegex.exec(unwrapped)) !== null) {
        index++;
        const status = match[1] === "x" ? "done" : match[1] === "!" ? "failed" : "pending";
        const rawDescr = match[2].trim();
        let description = rawDescr;
        let deps = [];
        let risk = "low";
        const riskMatch = description.match(RISK_RE);
        if (riskMatch) {
            risk = riskMatch[1];
            description = description.replace(RISK_RE, "").trim();
        }
        const depsBracket = description.match(DEPS_RE);
        if (depsBracket) {
            deps = depsBracket[1].split(",").map((d) => d.trim()).filter(Boolean);
            description = description.replace(DEPS_RE, "").trim();
        }
        else {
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
    if (steps.length === 0)
        return null;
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
export function hasPlanStructure(content) {
    if (!content)
        return false;
    const unwrapped = stripCodeFences(content);
    return PLAN_TITLE_RE.test(unwrapped) && /-\s*\[[ x!]\]/.test(unwrapped);
}
// ---- 风险颜色映射 ----
const RISK_COLORS = {
    low: { bg: "#e8f5e9", text: "#2e7d32" },
    medium: { bg: "#fff3e0", text: "#e65100" },
    high: { bg: "#ffebee", text: "#c62828" },
};
const RISK_LABELS = {
    low: "低",
    medium: "中",
    high: "高",
};
export default function PlanMessageCard({ plan, onExecute, executing, explorationCollapsed, onToggleExploration }) {
    const [expandedSteps, setExpandedSteps] = useState(new Set());
    const total = plan.steps.length;
    const completed = plan.steps.filter((s) => s.status === "done").length;
    const failed = plan.steps.filter((s) => s.status === "failed").length;
    const progress = total > 0 ? Math.round((completed / total) * 100) : 0;
    const toggleStep = (index) => {
        setExpandedSteps((prev) => {
            const next = new Set(prev);
            if (next.has(index))
                next.delete(index);
            else
                next.add(index);
            return next;
        });
    };
    const statusLabel = () => {
        if (plan.status === "completed")
            return "已完成";
        if (plan.status === "failed")
            return `${failed} 步失败`;
        if (plan.status === "executing")
            return `执行中 (${completed}/${total})`;
        return `${total} 个步骤`;
    };
    return (_jsxs("div", { className: "plan-card", children: [onToggleExploration && (_jsxs("div", { className: "plan-exploration-header", onClick: onToggleExploration, children: [_jsx("span", { className: "plan-exploration-toggle", children: explorationCollapsed ? "▸" : "▾" }), _jsx("span", { className: "plan-exploration-label", children: "\u601D\u8003\u8FC7\u7A0B" })] })), _jsxs("div", { className: "plan-card-header", children: [_jsxs("div", { className: "plan-card-title-row", children: [_jsx("span", { className: "plan-card-icon", children: plan.status === "completed" ? "✅" : plan.status === "executing" ? "🔄" : "📋" }), _jsx("span", { className: "plan-card-title", children: plan.title })] }), _jsxs("div", { className: "plan-card-status", children: [plan.status === "executing" && (_jsx("span", { className: "plan-status-badge executing", children: statusLabel() })), plan.status === "completed" && (_jsx("span", { className: "plan-status-badge completed", children: statusLabel() })), plan.status === "failed" && (_jsx("span", { className: "plan-status-badge failed", children: statusLabel() })), plan.status === "draft" && (_jsx("span", { className: "plan-status-badge draft", children: statusLabel() }))] })] }), (plan.status === "executing" || plan.status === "completed") && (_jsx("div", { className: "plan-progress-bar", children: _jsx("div", { className: "plan-progress-fill", style: { width: `${progress}%` } }) })), plan.objective && (_jsx("div", { className: "plan-objective", children: plan.objective })), _jsx("div", { className: "plan-steps", children: plan.steps.map((step) => {
                    const isExpanded = expandedSteps.has(step.index);
                    const riskColor = RISK_COLORS[step.risk] ?? RISK_COLORS.low;
                    return (_jsxs("div", { className: `plan-step ${step.status}`, children: [_jsxs("div", { className: "plan-step-header", onClick: () => toggleStep(step.index), children: [_jsx("span", { className: "plan-step-check", children: step.status === "done" ? "☑" : step.status === "failed" ? "☒" : "☐" }), _jsx("span", { className: `plan-step-desc ${step.status === "done" ? "done-text" : ""}`, children: step.description }), _jsx("span", { className: "plan-risk-badge", style: {
                                            backgroundColor: riskColor.bg,
                                            color: riskColor.text,
                                        }, children: RISK_LABELS[step.risk] }), _jsx("span", { className: "plan-step-toggle", children: isExpanded ? "▾" : "▸" })] }), isExpanded && step.deps.length > 0 && (_jsxs("div", { className: "plan-step-deps", children: [_jsx("span", { className: "deps-label", children: "\u4F9D\u8D56\uFF1A" }), step.deps.map((d, i) => (_jsx("span", { className: "deps-item", children: d }, i)))] }))] }, step.index));
                }) }), plan.status === "draft" && onExecute && (_jsx("div", { className: "plan-card-actions", children: _jsx("button", { className: "plan-execute-btn", onClick: () => onExecute?.(plan), disabled: executing, children: executing ? "执行中..." : "▶ 执行计划" }) })), plan.status === "completed" && (_jsx("div", { className: "plan-complete-hint", children: "\u5168\u90E8\u6B65\u9AA4\u5DF2\u5B8C\u6210" })), plan.status === "failed" && (_jsx("div", { className: "plan-failed-hint", children: "\u90E8\u5206\u6B65\u9AA4\u5931\u8D25\uFF0C\u8BF7\u67E5\u770B\u8BE6\u60C5\u5E76\u624B\u52A8\u5904\u7406" }))] }));
}
