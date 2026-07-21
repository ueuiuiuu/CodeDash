/**
 * Workflow Engine — multi-agent 编排引擎
 *
 * 支持 parallel / sequential / pipeline / loop 四种模式。
 * 通过 spawnAgent 回调与 MainAgent 集成，不直接依赖 MainAgent 内部实现。
 */

import type { WorkflowDef, WorkflowStep, AgentSpec, AgentResult, StageResult, WorkflowResult } from "./types.js";

/** 子 Agent 生成回调 */
export type SpawnAgentFn = (spec: AgentSpec) => Promise<AgentResult>;

/** 进度回调 */
export type ProgressFn = (event: {
  type: "step_start" | "step_end" | "agent_start" | "agent_end" | "stage_start" | "stage_end" | "loop_iteration";
  stepIndex?: number;
  stepType?: string;
  agentName?: string;
  stageName?: string;
  iteration?: number;
  message?: string;
}) => void;

export class WorkflowEngine {
  #spawnAgent: SpawnAgentFn;
  #onProgress?: ProgressFn;

  constructor(spawnAgent: SpawnAgentFn, onProgress?: ProgressFn) {
    this.#spawnAgent = spawnAgent;
    this.#onProgress = onProgress;
  }

  /**
   * 执行完整的 Workflow
   */
  async execute(def: WorkflowDef): Promise<WorkflowResult> {
    const stepResults: WorkflowResult["steps"] = [];

    for (let i = 0; i < def.steps.length; i++) {
      const step = def.steps[i];
      this.#onProgress?.({ type: "step_start", stepIndex: i, stepType: step.type, message: `Step ${i + 1}: ${step.type}` });

      let result: WorkflowResult["steps"][number];

      switch (step.type) {
        case "parallel":
          result = await this.#runParallel(step, i);
          break;
        case "sequential":
          result = await this.#runSequential(step, i);
          break;
        case "pipeline":
          result = await this.#runPipeline(step, i);
          break;
        case "loop":
          result = await this.#runLoop(step, i);
          break;
        default:
          throw new Error(`Unknown workflow step type: ${(step as any).type}`);
      }

      stepResults.push(result);
      this.#onProgress?.({ type: "step_end", stepIndex: i, stepType: step.type });
    }

    // 构建 summary
    const summary = this.#buildSummary(def, stepResults);

    return {
      name: def.name,
      description: def.description,
      steps: stepResults,
      summary,
    };
  }

  // ==========================================================
  // Parallel — 所有 Agent 同时执行
  // ==========================================================

  async #runParallel(step: Extract<WorkflowStep, { type: "parallel" }>, stepIndex: number): Promise<WorkflowResult["steps"][number]> {
    const agentResults: AgentResult[] = [];

    // 发射所有子 Agent（并行）
    const tasks = step.agents.map((agent) =>
      (async () => {
        this.#onProgress?.({ type: "agent_start", stepIndex, stepType: "parallel", agentName: agent.name });
        const result = await this.#spawnAgent(agent);
        this.#onProgress?.({ type: "agent_end", stepIndex, stepType: "parallel", agentName: agent.name });
        return result;
      })()
    );

    const results = await Promise.allSettled(tasks);
    for (let i = 0; i < results.length; i++) {
      const r = results[i];
      if (r.status === "fulfilled") {
        agentResults.push(r.value);
      } else {
        agentResults.push({
          name: step.agents[i]?.name ?? `agent-${i}`,
          success: false,
          output: "",
          error: r.reason instanceof Error ? r.reason.message : String(r.reason),
        });
      }
    }

    return { stepIndex, stepType: "parallel", agentResults };
  }

  // ==========================================================
  // Sequential — Agent 逐一执行
  // ==========================================================

  async #runSequential(step: Extract<WorkflowStep, { type: "sequential" }>, stepIndex: number): Promise<WorkflowResult["steps"][number]> {
    const agentResults: AgentResult[] = [];

    for (const agent of step.agents) {
      this.#onProgress?.({ type: "agent_start", stepIndex, stepType: "sequential", agentName: agent.name });
      const result = await this.#spawnAgent(agent);
      this.#onProgress?.({ type: "agent_end", stepIndex, stepType: "sequential", agentName: agent.name });
      agentResults.push(result);
    }

    return { stepIndex, stepType: "sequential", agentResults };
  }

  // ==========================================================
  // Pipeline — 每个 item 依次通过多个 stage
  // ==========================================================

  async #runPipeline(step: Extract<WorkflowStep, { type: "pipeline" }>, stepIndex: number): Promise<WorkflowResult["steps"][number]> {
    const stageResults: StageResult[] = [];

    for (const stage of step.stages) {
      this.#onProgress?.({ type: "stage_start", stepIndex, stepType: "pipeline", stageName: stage.name });

      const itemResults: StageResult["itemResults"] = [];

      for (let i = 0; i < step.items.length; i++) {
        const item = step.items[i];
        const prevResult = stageResults.length > 0
          ? stageResults[stageResults.length - 1].itemResults[i]?.output ?? ""
          : "";

        // 替换模板占位符
        const prompt = stage.promptTemplate
          .replaceAll("{{item}}", item)
          .replaceAll("{{prevResult}}", prevResult)
          .replaceAll("{{index}}", String(i));

        const agentSpec: AgentSpec = {
          name: `${stage.name}:${item.length > 30 ? item.slice(0, 30) + "..." : item}`,
          prompt,
          tools: "read", // pipeline 默认为只读探索
        };

        this.#onProgress?.({ type: "agent_start", stepIndex, stepType: "pipeline", agentName: agentSpec.name });
        const result = await this.#spawnAgent(agentSpec);
        this.#onProgress?.({ type: "agent_end", stepIndex, stepType: "pipeline", agentName: agentSpec.name });

        itemResults.push({
          item,
          index: i,
          success: result.success,
          output: result.output,
          error: result.error,
        });
      }

      stageResults.push({ stageName: stage.name, itemResults });
      this.#onProgress?.({ type: "stage_end", stepIndex, stepType: "pipeline", stageName: stage.name });
    }

    return { stepIndex, stepType: "pipeline", stageResults };
  }

  // ==========================================================
  // Loop — 循环执行直到条件满足
  // ==========================================================

  async #runLoop(step: Extract<WorkflowStep, { type: "loop" }>, stepIndex: number): Promise<WorkflowResult["steps"][number]> {
    const allOutputs: string[] = [];

    for (let i = 0; i < step.maxIterations; i++) {
      this.#onProgress?.({ type: "loop_iteration", stepIndex, stepType: "loop", iteration: i + 1, message: `Loop ${i + 1}/${step.maxIterations}` });

      // 构建累计 prompt：前几次的结果可以追加
      let prompt = step.agent.prompt;
      if (i > 0 && step.aggregateInstruction && allOutputs.length > 0) {
        prompt += `\n\n之前的发现 (${allOutputs.length} 项):\n${allOutputs.join("\n---\n")}\n\n${step.aggregateInstruction}`;
      }

      const iterAgent: AgentSpec = { ...step.agent, prompt };
      const result = await this.#spawnAgent(iterAgent);

      if (result.success && result.output.trim()) {
        allOutputs.push(result.output.trim());
      }

      // 达到目标数量则提前终止
      if (step.targetCount && allOutputs.length >= step.targetCount) {
        break;
      }

      // 如果 Agent 失败了但还有迭代次数，继续尝试
      if (!result.success && i === step.maxIterations - 1) {
        // 最后一次迭代失败，加入错误信息
        allOutputs.push(`[ERROR] ${result.error ?? "Unknown error"}`);
      }
    }

    return {
      stepIndex,
      stepType: "loop",
      loopIterations: allOutputs.length,
      loopTotalOutputs: allOutputs,
    };
  }

  // ==========================================================
  // Summary 构建
  // ==========================================================

  #buildSummary(def: WorkflowDef, stepResults: WorkflowResult["steps"]): string {
    const parts: string[] = [
      `# Workflow: ${def.name}`,
      `描述: ${def.description}`,
      `步骤数: ${def.steps.length}`,
      "",
    ];

    for (const step of stepResults) {
      parts.push(`## Step ${step.stepIndex + 1}: ${step.stepType}`);

      if (step.agentResults) {
        const total = step.agentResults.length;
        const succeeded = step.agentResults.filter((r) => r.success).length;
        parts.push(`Agents: ${succeeded}/${total} 成功`);
        for (const r of step.agentResults) {
          const status = r.success ? "✓" : "✗";
          parts.push(`  ${status} ${r.name}`);
          if (r.error) parts.push(`    错误: ${r.error}`);
        }
      }

      if (step.stageResults) {
        for (const sr of step.stageResults) {
          const total = sr.itemResults.length;
          const succeeded = sr.itemResults.filter((r) => r.success).length;
          parts.push(`Stage "${sr.stageName}": ${succeeded}/${total} 成功`);
          for (const ir of sr.itemResults) {
            const status = ir.success ? "✓" : "✗";
            parts.push(`  ${status} [${ir.index}] ${ir.item.length > 50 ? ir.item.slice(0, 50) + "..." : ir.item}`);
          }
        }
      }

      if (step.loopTotalOutputs && step.loopTotalOutputs.length > 0) {
        parts.push(`循环: ${step.loopIterations} 次迭代`);
        parts.push(`发现: ${step.loopTotalOutputs.length} 项`);
        // 最多展示前 5 项的输出摘要
        const toShow = step.loopTotalOutputs.slice(0, 5);
        for (const output of toShow) {
          const firstLine = output.split("\n")[0].slice(0, 100);
          parts.push(`  - ${firstLine}`);
        }
        if (step.loopTotalOutputs.length > 5) {
          parts.push(`  ... 还有 ${step.loopTotalOutputs.length - 5} 项`);
        }
      }

      parts.push("");
    }

    return parts.join("\n");
  }
}
