/**
 * subagent_explore 工具定义
 *
 * 只读探索子Agent。入参是父Agent给出的探索提示词(prompt)，
 * 实际执行由 MainAgent.#runSubAgent() 拦截处理（不走 ToolExecutor）。
 *
 * 约束：
 * - 仅拥有只读工具（ReadFile / Grep / Glob / WebFetch / code_search / expand_turn / 浏览器只读）
 * - 不能创建子Agent（无 subagent_explore 工具）
 * - 不能写文件/执行 bash/操作桌面
 * - 支持并行调用，最终仅返回结论给父Agent，探索过程的上下文不暴露给父Agent
 */

import type { ToolDef } from "../../types.js";

const PARAMETERS = {
  type: "object" as const,
  properties: {
    prompt: {
      type: "string" as const,
      description:
        "Detailed exploration instructions for the sub-agent. " +
        "Describe what to search for, which codebase areas to investigate, " +
        "what patterns or structures to look for, and what kind of conclusion to return. " +
        "Example: 'Search the project for all authentication-related code including " +
        "middleware, login handlers, token management, and frontend interceptors. " +
        "Return file paths, auth flow summary, and key code snippets.'",
    },
  },
  required: ["prompt"],
};

export const subagentExploreTool: ToolDef = {
  name: "subagent_explore",
  description:
    "Launch a read-only exploration sub-agent to thoroughly investigate a codebase. " +
    "Use this for broad, multi-step searches that require multiple file reads, greps, " +
    "and globs to answer a complex question. The sub-agent runs independently with " +
    "only read tools — it cannot modify files. Results are returned as a structured " +
    "conclusion. Multiple sub-agents can run in parallel for independent exploration tasks.",
  parameters: PARAMETERS,
  requiresApproval: false,

  // 实际执行在 MainAgent.#runSubAgent() 中，此处为占位
  execute: async () => {
    return {
      success: false,
      output: "",
      error: "subagent_explore must be executed by MainAgent.#runSubAgent()",
    };
  },
};