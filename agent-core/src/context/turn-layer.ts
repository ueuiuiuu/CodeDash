/**
 * TurnLayer — Turn 细粒度索引
 *
 * 按任务分片索引 turn 的 summary 和消息内容。
 * 使用 MiniSearch (BM25)。
 */

import MiniSearch from "minisearch";
import type { Turn } from "../types.js";
import { cosineSimilarity, bigramTokenizer } from "./task-layer.js";

interface TurnDoc {
  id: string;
  taskId: string;
  content: string;
}

type SearchResult = {
  turn: Turn;
  score: number;
  terms: string[];
};

export class TurnLayer {
  #index: MiniSearch<TurnDoc>;
  #turns = new Map<string, Turn>();
  #vectors = new Map<string, Float32Array>();

  constructor() {
    this.#index = new MiniSearch<TurnDoc>({
      fields: ["content"],
      storeFields: ["taskId"],
      tokenize: bigramTokenizer,
      searchOptions: {
        prefix: true,
        fuzzy: 0.2,
      },
    });
  }

  /** 索引一个 turn */
  addTurn(turn: Turn): void {
    this.#turns.set(turn.id, turn);

    const contentText = turn.messages
      .map((m) => `${m.role}: ${m.content}`)
      .join("\n");

    const doc: TurnDoc = {
      id: turn.id,
      taskId: turn.taskId ?? "",
      content: contentText.slice(0, 5000),
    };

    if (this.#index.has(turn.id)) {
      this.#index.replace(doc);
    } else {
      this.#index.add(doc);
    }
  }

  /** 添加向量 */
  setEmbedding(turnId: string, embedding: Float32Array): void {
    this.#vectors.set(turnId, embedding);
  }

  /**
   * BM25 搜索, 可限定在指定 taskId 集合内
   * @param taskIds 可选, 限定搜索的 taskId 列表
   */
  search(query: string, topK: number = 5, taskIds?: string[]): SearchResult[] {
    let results = this.#index.search(query, { prefix: true, fuzzy: 0.2 });

    if (taskIds && taskIds.length > 0) {
      const taskSet = new Set(taskIds);
      results = results.filter((r) => taskSet.has(r.taskId));
    }

    return results.slice(0, topK).map((r) => ({
      turn: this.#turns.get(r.id)!,
      score: r.score,
      terms: r.terms,
    }));
  }

  /** 向量搜索 */
  searchVector(
    queryEmbedding: Float32Array,
    topK: number = 5,
    taskIds?: string[],
  ): SearchResult[] {
    const scored: Array<{ turnId: string; score: number }> = [];
    const taskSet = taskIds ? new Set(taskIds) : null;

    for (const [turnId, emb] of this.#vectors) {
      const turn = this.#turns.get(turnId);
      if (taskSet && turn && !taskSet.has(turn.taskId ?? "")) continue;
      scored.push({ turnId, score: cosineSimilarity(queryEmbedding, emb) });
    }

    scored.sort((a, b) => b.score - a.score);
    return scored.slice(0, topK).map((s) => ({
      turn: this.#turns.get(s.turnId)!,
      score: s.score,
      terms: [],
    }));
  }

  /** 获取指定任务的 turn 数量 */
  countByTask(taskId: string): number {
    let count = 0;
    for (const t of this.#turns.values()) {
      if (t.taskId === taskId) count++;
    }
    return count;
  }

  get size(): number {
    return this.#turns.size;
  }

  /** 序列化为可 JSON 持久化的对象 */
  serialize(): object {
    return {
      turns: [...this.#turns.entries()],
      vectors: [...this.#vectors.entries()].map(([id, emb]) => [
        id,
        Array.from(emb),
      ]),
      indexJson: this.#index.toJSON(),
    };
  }

  /** 从序列化数据恢复 */
  loadFrom(data: any): void {
    this.#turns = new Map(data.turns);
    this.#vectors = new Map(
      data.vectors.map(([id, arr]: [string, number[]]) => [
        id,
        new Float32Array(arr),
      ]),
    );
    this.#index = MiniSearch.loadJSON(JSON.stringify(data.indexJson), {
      fields: ["content"],
      storeFields: ["taskId"],
      tokenize: bigramTokenizer,
      searchOptions: {
        prefix: true,
        fuzzy: 0.2,
      },
    });
  }
}