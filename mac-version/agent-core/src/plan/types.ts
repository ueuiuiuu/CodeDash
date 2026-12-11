/**
 * Plan 模块类型定义
 *
 * Plan 模式通过 .plan.md 文件驱动状态同步：
 *   磁盘文件为唯一真相源，内存数据仅作执行中转。
 */

/** 单个计划步骤 */
export type PlanStep = {
  /** 步骤序号 (从 1 开始) */
  index: number;
  /** 步骤描述 */
  description: string;
  /** 步骤状态 */
  status: "pending" | "done" | "failed";
  /** 依赖的其他步骤描述列表 (如 ["步骤1", "步骤2"]) */
  deps: string[];
  /** 风险等级 */
  risk: "low" | "medium" | "high";
};

/** 全局待办项 (与 todo_write 工具联动) */
export type TodoItem = {
  id: string;
  content: string;
  status: "pending" | "in_progress" | "completed" | "cancelled";
  dependencies?: string[];
};

/** 解析后的 Plan 文件 */
export type PlanFile = {
  title: string;
  objective: string;
  steps: PlanStep[];
  /** 整体状态 */
  status: "draft" | "executing" | "completed" | "failed";
};

/** Plan 流事件 — 扩展 StreamEvent 联合类型 */
export type PlanStreamEvent =
  | {
      type: "plan_generated";
      /** 解析后的 Plan 数据 */
      plan: PlanFile;
      /** 原始 markdown 内容 */
      rawContent: string;
    }
  | {
      type: "plan_step_update";
      /** 更新后的完整 Plan 数据 */
      plan: PlanFile;
    }
  | {
      type: "plan_complete";
      plan: PlanFile;
    };