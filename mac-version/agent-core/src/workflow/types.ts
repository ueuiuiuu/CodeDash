/**
 * Workflow 类型定义
 *
 * Workflow 是 multi-agent 编排系统，支持：
 * - parallel: 多个子 Agent 并行执行
 * - sequential: 多个子 Agent 顺序执行
 * - pipeline: 多个条目依次通过多个处理阶段
 * - loop: 循环执行直到满足条件
 */

/** 子 Agent 配置 */
export type AgentSpec = {
  /** Agent 名称（用于标识和结果引用） */
  name: string;
  /** 发给子 Agent 的 prompt */
  prompt: string;
  /** 工具访问权限 */
  tools: "read" | "write" | "bash" | "all";
};

/** Pipeline 阶段定义 */
export type StageSpec = {
  /** 阶段名称 */
  name: string;
  /**
   * prompt 模板，支持占位符:
   *   {{item}}        — 当前处理的条目
   *   {{prevResult}}  — 上一阶段的输出
   *   {{index}}       — 当前条目索引
   */
  promptTemplate: string;
};

/** Workflow 步骤定义 */
export type WorkflowStep =
  | { type: "parallel"; agents: AgentSpec[] }
  | { type: "sequential"; agents: AgentSpec[] }
  | { type: "pipeline"; items: string[]; stages: StageSpec[] }
  | {
      type: "loop";
      agent: AgentSpec;
      maxIterations: number;
      /** 可选：达到此数量后提前终止 */
      targetCount?: number;
      /** 可选：每次循环后对结果的累计 prompt */
      aggregateInstruction?: string;
    };

/** 完整的 Workflow 定义 */
export type WorkflowDef = {
  name: string;
  description: string;
  steps: WorkflowStep[];
};

/** 单个子 Agent 的执行结果 */
export type AgentResult = {
  name: string;
  success: boolean;
  output: string;
  error?: string;
};

/** Pipeline 阶段处理结果 */
export type StageResult = {
  stageName: string;
  itemResults: Array<{
    item: string;
    index: number;
    success: boolean;
    output: string;
    error?: string;
  }>;
};

/** Workflow 执行结果 */
export type WorkflowResult = {
  name: string;
  description: string;
  steps: Array<{
    stepIndex: number;
    stepType: string;
    agentResults?: AgentResult[];
    stageResults?: StageResult[];
    loopIterations?: number;
    loopTotalOutputs?: string[];
  }>;
  /** 汇总后的文本（有 stages 时取最后 stage 的输出，否则取全部 agent 输出） */
  summary: string;
};
