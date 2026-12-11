/**
 * TaskLayer — 任务粗粒度索引
 *
 * 使用 MiniSearch (BM25) 索引任务的 summary 和 keyDecisions。
 * 可选: 向量索引 (embedding) 用于语义搜索。
 */

import MiniSearch from "minisearch";
import type { Task } from "../types.js";

/**
 * 中文兼容分词器 — 对中文字符做 bigram 切分，
 * 对英文/数字按空格和标点拆分。
 * 确保中文关键词可被 BM25 索引和检索。
 */
export function bigramTokenizer(text: string): string[] {
  const tokens: string[] = [];
  // 先按空白/标点拆分英文/数字
  const segments = text.split(/[\s,.!?;:()\[\]{}"'\n\r]+/);
  for (const seg of segments) {
    if (!seg) continue;
    // 分离中文和非中文字符
    const parts = seg.match(/[\u4e00-\u9fff]+|[^\u4e00-\u9fff]+/g);
    if (!parts) continue;
    for (const part of parts) {
      if (/[\u4e00-\u9fff]/.test(part)) {
        // 中文: bigram 切分
        for (let i = 0; i < part.length - 1; i++) {
          tokens.push(part.slice(i, i + 2));
        }
        // 单字也保留
        for (const ch of part) tokens.push(ch);
      } else {
        // 英文/数字: 直接作为 token
        if (part.length > 0) tokens.push(part.toLowerCase());
      }
    }
  }
  return tokens;
}

interface TaskDoc {
  id: string;
  summary: string;
  keyDecisionsStr: string;
  keyFiles: string;
}

type SearchResult = {
  task: Task;
  score: number;
  terms: string[];
};

export class TaskLayer {
  #index: MiniSearch<TaskDoc>;
  #tasks = new Map<string, Task>();
  #vectors = new Map<string, Float32Array>(); // taskId → embedding

  constructor() {
    this.#index = new MiniSearch<TaskDoc>({
      fields: ["summary", "keyDecisionsStr", "keyFiles"],
      storeFields: ["summary", "keyFiles"],
      tokenize: bigramTokenizer,
      searchOptions: {
        boost: { summary: 2, keyDecisionsStr: 1.5, keyFiles: 1 },
        prefix: true,
        fuzzy: 0.2,
      },
    });
  }

  /** 索引一个任务 */
  addTask(task: Task): void {
    this.#tasks.set(task.taskId, task);

    const doc: TaskDoc = {
      id: task.taskId,
      summary: task.summary,
      keyDecisionsStr: task.keyDecisions.join(" "),
      keyFiles: task.keyFiles.join(" "),
    };

    if (this.#index.has(task.taskId)) {
      this.#index.replace(doc);
    } else {
      this.#index.add(doc);
    }
  }

  /** 添加向量 */
  setEmbedding(taskId: string, embedding: Float32Array): void {
    this.#vectors.set(taskId, embedding);
  }

  /** BM25 搜索 */
  search(query: string, topK: number = 3): SearchResult[] {
    const results = this.#index.search(query, { prefix: true, fuzzy: 0.2 });
    return results.slice(0, topK).map((r) => ({
      task: this.#tasks.get(r.id)!,
      score: r.score,
      terms: r.terms,
    }));
  }

  /** 向量相似度搜索 (cosine) */
  searchVector(queryEmbedding: Float32Array, topK: number = 3): SearchResult[] {
    const scored: Array<{ taskId: string; score: number }> = [];
    for (const [taskId, emb] of this.#vectors) {
      const sim = cosineSimilarity(queryEmbedding, emb);
      scored.push({ taskId, score: sim });
    }
    scored.sort((a, b) => b.score - a.score);

    return scored.slice(0, topK).map((s) => ({
      task: this.#tasks.get(s.taskId)!,
      score: s.score,
      terms: [],
    }));
  }

  /** 获取任务 */
  getTask(id: string): Task | undefined {
    return this.#tasks.get(id);
  }

  /** 任务总数 */
  get size(): number {
    return this.#tasks.size;
  }

  /** 序列化为可 JSON 持久化的对象 */
  serialize(): object {
    return {
      tasks: [...this.#tasks.entries()],
      vectors: [...this.#vectors.entries()].map(([id, emb]) => [
        id,
        Array.from(emb),
      ]),
      indexJson: this.#index.toJSON(),
    };
  }

  /** 从序列化数据恢复 */
  loadFrom(data: any): void {
    this.#tasks = new Map(data.tasks);
    this.#vectors = new Map(
      data.vectors.map(([id, arr]: [string, number[]]) => [
        id,
        new Float32Array(arr),
      ]),
    );
    this.#index = MiniSearch.loadJSON(JSON.stringify(data.indexJson), {
      fields: ["summary", "keyDecisionsStr", "keyFiles"],
      storeFields: ["summary", "keyFiles"],
      tokenize: bigramTokenizer,
      searchOptions: {
        boost: { summary: 2, keyDecisionsStr: 1.5, keyFiles: 1 },
        prefix: true,
        fuzzy: 0.2,
      },
    });
  }
}

/** Cosine 相似度。维度不一致时返回 0（视为不相关） */
export function cosineSimilarity(a: Float32Array, b: Float32Array): number {
  if (a.length !== b.length) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  if (normA === 0 || normB === 0) return 0;
  return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}