/**
 * 追踪采集器（agent-core 侧）
 *
 * 职责：把一轮对话（一个 Turn）里发生的事情记成一棵观测树，然后在轮次结束时
 * 一次性交给主进程写进 SQLite。
 *
 * 几个刻意的设计：
 *
 * 1. **只在 turn 结束时提交一次**，而不是每个 span 一次 RPC。
 *    一轮对话可能有几十个 span，逐个走 host RPC 会带来大量小请求；
 *    一次提交既省往返，也天然成为一个事务（要么整轮落库，要么不落）。
 *
 * 2. **采集开关的判定在主进程**（见 main.ts 的 langfuse/trace/upsert handler）。
 *    agent-core 不维护这个状态，只在本轮开始时问一次、并缓存一小段时间，
 *    避免被关掉的项目还在白白构造和传输大 payload。
 *
 * 3. **采集失败绝不影响对话**。所有上报都包在 try/catch 里，失败只写 stderr。
 *    追踪是旁路能力，它出问题不该让用户连话都说不了。
 */

import { randomUUID } from "node:crypto";
import { hostRequest } from "../ipc/host-bridge.js";

export type ObservationType =
  | "SPAN"
  | "EVENT"
  | "GENERATION"
  | "AGENT"
  | "TOOL"
  | "CHAIN"
  | "RETRIEVER"
  | "EVALUATOR"
  | "EMBEDDING"
  | "GUARDRAIL";

export type ObservationLevel = "DEBUG" | "DEFAULT" | "WARNING" | "ERROR";

/** 与主进程 langfuse-db 的 ObservationInput 对齐；字段名用 camelCase，由主进程转成列 */
export type ObservationRecord = {
  id: string;
  traceId: string;
  parentObservationId: string | null;
  type: ObservationType;
  name: string | null;
  level: ObservationLevel;
  statusMessage: string | null;
  /** 毫秒时间戳 */
  startTime: number;
  endTime: number | null;
  completionStartTime: number | null;
  model: string | null;
  modelParameters: unknown;
  input: unknown;
  output: unknown;
  metadata: unknown;
  usageDetails: Record<string, number> | null;
  costDetails: Record<string, number> | null;
  inputUsage: number | null;
  outputUsage: number | null;
  totalUsage: number | null;
  inputCost: number | null;
  outputCost: number | null;
  totalCost: number | null;
  toolDefinitions: unknown;
  toolCalls: unknown;
  toolCallNames: string[] | null;
};

type OpenSpan = {
  record: ObservationRecord;
  /** 开始时间在提交时用来算 latency */
  startedAt: number;
};

/** 采集开关的缓存时长：避免每轮都问一次主进程 */
const ENABLED_CACHE_MS = 30_000;

let enabledCache: { workspaceRoot: string; enabled: boolean; at: number } | null = null;

async function isTracingEnabled(workspaceRoot: string | null): Promise<boolean> {
  if (!workspaceRoot) return true;
  const now = Date.now();
  if (enabledCache && enabledCache.workspaceRoot === workspaceRoot && now - enabledCache.at < ENABLED_CACHE_MS) {
    return enabledCache.enabled;
  }
  try {
    const res = (await hostRequest("langfuse/trace/enabled", { workspaceRoot })) as
      | { enabled?: boolean }
      | undefined;
    const enabled = res?.enabled !== false;
    enabledCache = { workspaceRoot, enabled, at: now };
    return enabled;
  } catch {
    // 主进程不可用（例如独立跑 agent-core 做测试）时按"不采集"处理，
    // 避免在没有接收方的情况下白白构造数据
    enabledCache = { workspaceRoot, enabled: false, at: now };
    return false;
  }
}

/** 调用方可以清掉缓存（例如设置里刚改了开关） */
export function invalidateTracingEnabledCache(): void {
  enabledCache = null;
}

/** 当前这一轮的采集上下文 */
class TurnTrace {
  readonly traceId: string;
  readonly sessionId: string;
  readonly workspaceRoot: string | null;
  readonly name: string | null;
  readonly startedAt: number;
  input: unknown;
  private readonly spans = new Map<string, OpenSpan>();
  /** 观测之间的父子关系由调用方传入 parentId 决定 */
  constructor(params: {
    sessionId: string;
    workspaceRoot: string | null;
    turnId: string;
    name: string | null;
    input: unknown;
  }) {
    this.traceId = params.turnId;
    this.sessionId = params.sessionId;
    this.workspaceRoot = params.workspaceRoot;
    this.name = params.name;
    this.input = params.input;
    this.startedAt = Date.now();
  }

  addSpan(params: {
    id?: string;
    parentId?: string | null;
    type: ObservationType;
    name?: string | null;
    input?: unknown;
    metadata?: unknown;
    model?: string | null;
    level?: ObservationLevel;
    statusMessage?: string | null;
    toolDefinitions?: unknown;
    toolCalls?: unknown;
    toolCallNames?: string[] | null;
  }): string {
    const id = params.id ?? randomUUID();
    const record: ObservationRecord = {
      id,
      traceId: this.traceId,
      parentObservationId: params.parentId ?? null,
      type: params.type,
      name: params.name ?? null,
      level: params.level ?? "DEFAULT",
      statusMessage: params.statusMessage ?? null,
      startTime: Date.now(),
      endTime: null,
      completionStartTime: null,
      model: params.model ?? null,
      modelParameters: null,
      input: params.input ?? null,
      output: null,
      metadata: params.metadata ?? null,
      usageDetails: null,
      costDetails: null,
      inputUsage: null,
      outputUsage: null,
      totalUsage: null,
      inputCost: null,
      outputCost: null,
      totalCost: null,
      toolDefinitions: params.toolDefinitions ?? null,
      toolCalls: params.toolCalls ?? null,
      toolCallNames: params.toolCallNames ?? null,
    };
    this.spans.set(id, { record, startedAt: record.startTime });
    return id;
  }

  /** 结束一个 span 并补上结果字段。id 不存在时静默忽略（例如开关中途被关掉） */
  endSpan(
    id: string,
    patch: {
      output?: unknown;
      level?: ObservationLevel;
      statusMessage?: string | null;
      completionStartTime?: number | null;
      usage?: { promptTokens?: number; completionTokens?: number; totalTokens?: number } | null;
      metadata?: unknown;
    } = {},
  ): void {
    const span = this.spans.get(id);
    if (!span) return;
    span.record.endTime = Date.now();
    if (patch.output !== undefined) span.record.output = patch.output;
    if (patch.level) span.record.level = patch.level;
    if (patch.statusMessage !== undefined) span.record.statusMessage = patch.statusMessage;
    if (patch.completionStartTime !== undefined) span.record.completionStartTime = patch.completionStartTime;
    if (patch.metadata !== undefined) span.record.metadata = patch.metadata;

    if (patch.usage) {
      const input = patch.usage.promptTokens ?? 0;
      const output = patch.usage.completionTokens ?? 0;
      const total = patch.usage.totalTokens ?? input + output;
      span.record.usageDetails = { input, output };
      span.record.inputUsage = input;
      span.record.outputUsage = output;
      span.record.totalUsage = total;
    }
  }

  /** 所有已登记的观测，按开始时间排序，便于落库后树的顺序稳定 */
  observations(): ObservationRecord[] {
    return [...this.spans.values()]
      .map((s) => s.record)
      .sort((a, b) => a.startTime - b.startTime);
  }
}

let currentTurn: TurnTrace | null = null;

/**
 * 开始一轮采集。返回 false 表示这一轮不采集（开关关闭），
 * 调用方后续的 addSpan/endSpan 会自动变成空操作。
 */
export async function beginTurn(params: {
  sessionId: string;
  workspaceRoot: string | null;
  turnId: string;
  name: string | null;
  input: unknown;
}): Promise<boolean> {
  currentTurn = null;
  const enabled = await isTracingEnabled(params.workspaceRoot);
  if (!enabled) return false;
  currentTurn = new TurnTrace(params);
  // root span：代表这一轮本身（type=AGENT）
  currentTurn.addSpan({
    id: `turn-${params.turnId}`,
    type: "AGENT",
    name: params.name ?? "turn",
    input: params.input,
  });
  return true;
}

/** 本轮是否在采集 */
export function isCollecting(): boolean {
  return currentTurn !== null;
}

/** 登记一个子 span，返回 id（未采集时返回空字符串） */
export function addSpan(params: Parameters<TurnTrace["addSpan"]>[0]): string {
  return currentTurn?.addSpan(params) ?? "";
}

/** 结束一个子 span */
export function endSpan(id: string, patch?: Parameters<TurnTrace["endSpan"]>[1]): void {
  if (!id) return;
  currentTurn?.endSpan(id, patch);
}

/** 根 span 的 id（本轮自身），用作默认父节点 */
export function rootSpanId(): string {
  return currentTurn ? `turn-${currentTurn.traceId}` : "";
}

/**
 * 结束本轮并提交。失败只写 stderr，绝不影响对话流程。
 */
export async function endTurn(params: { output?: unknown; error?: string } = {}): Promise<void> {
  const turn = currentTurn;
  currentTurn = null;
  if (!turn) return;

  try {
    if (params.error) {
      turn.endSpan(`turn-${turn.traceId}`, {
        level: "ERROR",
        statusMessage: params.error,
        output: params.output,
      });
    } else {
      turn.endSpan(`turn-${turn.traceId}`, { output: params.output });
    }

    await hostRequest("langfuse/trace/upsert", {
      trace: {
        id: turn.traceId,
        sessionId: turn.sessionId,
        workspaceRoot: turn.workspaceRoot,
        name: turn.name,
        timestamp: turn.startedAt,
        input: turn.input,
        output: params.output ?? null,
        metadata: params.error ? { error: params.error } : null,
      },
      observations: turn.observations(),
    });
  } catch (e) {
    // 追踪是旁路能力：上报失败不该影响用户
    process.stderr.write(
      `[agent-core] 追踪上报失败（不影响对话）: ${e instanceof Error ? e.message : String(e)}\n`,
    );
  }
}
