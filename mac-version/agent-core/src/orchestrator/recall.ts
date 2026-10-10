/**
 * Recall — 双层召回入口
 *
 * Phase 1: TaskLayer 粗搜 → top-K 相关任务
 * Phase 2: TurnLayer 精搜 → 在命中任务内搜 top-M 相关 turn
 * 融合方式: Reciprocal Rank Fusion (RRF)
 * 返回 RankedMemory[] 供 context-manager 注入上下文
 */

import type { RankedMemory, Turn } from "../types.js";
import { config } from "../config.js";
import type { TaskLayer } from "../context/task-layer.js";
import type { TurnLayer } from "../context/turn-layer.js";

// ---- RRF 融合 ----

/**
 * Reciprocal Rank Fusion: rrf(d) = Σ 1/(k + rank_i(d))
 * k=60 是 RRF 论文推荐值，跨场景稳定。
 */
function rrf(k: number, ...ranks: number[]): number {
  let score = 0;
  for (const r of ranks) {
    if (r > 0) score += 1 / (k + r);
  }
  return score;
}

/**
 * 对两个已排序的结果列表做 RRF 融合。
 * 每个结果携带 { id, data }，按融合后的 RRF 分数降序排列。
 */
function rrfFuse<T>(
  listA: Array<{ id: string; data: T }>,
  listB: Array<{ id: string; data: T }>,
  k: number,
): Array<{ id: string; data: T; score: number }> {
  const rankA = new Map<string, number>();
  const rankB = new Map<string, number>();

  listA.forEach((item, i) => rankA.set(item.id, i + 1));
  listB.forEach((item, i) => rankB.set(item.id, i + 1));

  const allIds = new Set([...rankA.keys(), ...rankB.keys()]);
  const scores: Array<{ id: string; data: T; score: number }> = [];

  for (const id of allIds) {
    const rA = rankA.get(id) ?? 0;
    const rB = rankB.get(id) ?? 0;
    const data = listA.find((x) => x.id === id)?.data ?? listB.find((x) => x.id === id)!.data;
    scores.push({ id, data, score: rrf(k, rA, rB) });
  }

  scores.sort((a, b) => b.score - a.score);
  return scores;
}

// ---- 召回入口 ----

export async function recall(
  currentContext: string,
  taskLayer: TaskLayer,
  turnLayer: TurnLayer,
  queryEmbedding?: Float32Array,
): Promise<RankedMemory[]> {
  const k = config.memory.rrfK;

  // Phase 1: 粗搜 TaskLayer
  const bm25Tasks = taskLayer.search(
    currentContext,
    config.memory.taskCoarseTopK,
  );

  let vectorTasks: Awaited<ReturnType<typeof taskLayer.search>> = [];
  if (queryEmbedding) {
    try {
      vectorTasks = taskLayer.searchVector(
        queryEmbedding,
        config.memory.taskCoarseTopK,
      );
    } catch {
      // 向量搜索不可用, 仅用 BM25
    }
  }

  // RRF 融合 Task 结果
  const fusedTasks = rrfFuse(
    bm25Tasks.map((r) => ({ id: r.task.taskId, data: r.task })),
    vectorTasks.map((r) => ({ id: r.task.taskId, data: r.task })),
    k,
  );

  const topTasks = fusedTasks.slice(0, config.memory.taskCoarseTopK);

  if (topTasks.length === 0) {
    // TaskLayer 无内容时降级为直接搜索 TurnLayer（不限定 task）
    const bm25Turns = turnLayer.search(
      currentContext,
      config.memory.recallTopK,
    );

    let vectorTurns: Awaited<ReturnType<typeof turnLayer.search>> = [];
    if (queryEmbedding) {
      try {
        vectorTurns = turnLayer.searchVector(
          queryEmbedding,
          config.memory.recallTopK,
        );
      } catch { /* ignore */ }
    }

    const fusedTurns = rrfFuse(
      bm25Turns.map((r) => ({ id: r.turn.id, data: { turn: r.turn, terms: r.terms } })),
      vectorTurns.map((r) => ({ id: r.turn.id, data: { turn: r.turn, terms: [] as string[] } })),
      k,
    );

    return fusedTurns.slice(0, config.memory.recallTopK).map((t) => ({
      score: t.score,
      task: undefined,
      turns: [t.data.turn],
      snippet: t.data.turn.messages
        .map((m) => m.content)
        .join(" ")
        .slice(0, 300),
    }));
  }

  // Phase 2: 精搜 TurnLayer (限定在命中任务内)
  const taskIds = topTasks.map((t) => t.id);

  const bm25Turns = turnLayer.search(
    currentContext,
    config.memory.turnFineTopK,
    taskIds,
  );

  let vectorTurns: Awaited<ReturnType<typeof turnLayer.search>> = [];
  if (queryEmbedding) {
    try {
      vectorTurns = turnLayer.searchVector(
        queryEmbedding,
        config.memory.turnFineTopK,
        taskIds,
      );
    } catch {
      // ignore
    }
  }

  // RRF 融合 Turn 结果
  const fusedTurns = rrfFuse(
    bm25Turns.map((r) => ({ id: r.turn.id, data: { turn: r.turn, terms: r.terms } })),
    vectorTurns.map((r) => ({ id: r.turn.id, data: { turn: r.turn, terms: [] as string[] } })),
    k,
  );

  const topTurns = fusedTurns.slice(0, config.memory.recallTopK);

  // 组装结果
  return topTurns.map((t) => {
    const task = topTasks.find((tt) => tt.id === t.data.turn.taskId);
    return {
      score: t.score,
      task: task?.data,
      turns: [t.data.turn],
      snippet: t.data.turn.messages
        .map((m) => m.content)
        .join(" ")
        .slice(0, 300),
    };
  });
}