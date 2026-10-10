/**
 * VectorStore — 内存向量库 + JSON 持久化
 *
 * 存储 chunk 元数据和向量，支持余弦相似度搜索。
 * 多维度共存：同一 chunk 在不同模型下可存储多份向量（key = dim:chunkId）。
 * 持久化到磁盘 JSON 文件，启动时恢复。
 */

import * as fs from "node:fs";
import * as path from "node:path";
import type { CodeChunk, CodeSearchResult, VectorStoreData } from "./types.js";
import { vecStorePath } from "./model-lock.js";

/** 维度前缀 → chunkId */
function vecKey(dim: number, chunkId: string): string {
  return `${dim}:${chunkId}`;
}

export class VectorStore {
  #chunks = new Map<string, Omit<CodeChunk, "vector">>();
  #vectors = new Map<string, Float32Array>();
  #dimensions = new Set<number>();
  #workspaceRoot: string;

  constructor(workspaceRoot: string) {
    this.#workspaceRoot = workspaceRoot;
  }

  get size(): number {
    return this.#vectors.size;
  }

  get dimensions(): number[] {
    return [...this.#dimensions];
  }

  /** 检查指定维度的向量是否存在 */
  hasDimension(dim: number): boolean {
    return this.#dimensions.has(dim);
  }

  /** 设置向量。同一 chunk 的不同维度向量共存，不互相覆盖。 */
  set(chunk: CodeChunk, vector: Float32Array): void {
    this.#dimensions.add(vector.length);

    const { vector: _, ...rest } = chunk;
    this.#chunks.set(chunk.id, rest);
    this.#vectors.set(vecKey(vector.length, chunk.id), vector);
  }

  /** 批量删除指定 chunk id 的所有维度向量 + 元数据 */
  delete(ids: string[]): void {
    for (const id of ids) {
      this.#chunks.delete(id);
      // 删除所有维度的向量
      for (const dim of this.#dimensions) {
        this.#vectors.delete(vecKey(dim, id));
      }
    }
  }

  /** 删除指定文件的所有 chunk（所有维度） */
  deleteByFile(filePath: string): void {
    const toDelete: string[] = [];
    for (const [id, chunk] of this.#chunks) {
      if (chunk.filePath === filePath) toDelete.push(id);
    }
    this.delete(toDelete);
  }

  /**
   * 余弦相似度搜索。
   * 自动按查询向量维度匹配对应索引。
   * @returns 按相似度降序排列的结果列表
   */
  search(queryVector: Float32Array, topK: number = 10): CodeSearchResult[] {
    const results: CodeSearchResult[] = [];
    const dim = queryVector.length;

    for (const [key, vec] of this.#vectors) {
      // 按键的前缀过滤：仅匹配同维度的向量
      if (!key.startsWith(`${dim}:`)) continue;
      const chunkId = key.slice(String(dim).length + 1); // 去掉 "384:"
      const sim = cosineSimilarity(queryVector, vec);
      const chunk = this.#chunks.get(chunkId);
      if (chunk) {
        results.push({ chunk, score: sim });
      }
    }

    results.sort((a, b) => b.score - a.score);
    return results.slice(0, topK);
  }

  /** 清空所有数据 */
  clear(): void {
    this.#chunks.clear();
    this.#vectors.clear();
    this.#dimensions.clear();
  }

  /** 序列化到磁盘 */
  persist(): void {
    const storePath = vecStorePath(this.#workspaceRoot);
    const data: VectorStoreData = {
      dimensions: [...this.#dimensions],
      vectors: Object.fromEntries(
        [...this.#vectors.entries()].map(([id, vec]) => [id, Array.from(vec)]),
      ),
      chunks: Object.fromEntries(this.#chunks),
    };

    // 确保目录存在
    const dir = path.dirname(storePath);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });

    fs.writeFileSync(storePath, JSON.stringify(data), "utf-8");
  }

  /** 从磁盘恢复（兼容旧单维度格式） */
  load(): boolean {
    const storePath = vecStorePath(this.#workspaceRoot);
    try {
      const raw = fs.readFileSync(storePath, "utf-8");
      const data = JSON.parse(raw);

      // 兼容旧格式: dimension: number
      if (Array.isArray(data.dimensions)) {
        this.#dimensions = new Set(data.dimensions);
      } else if (typeof data.dimension === "number") {
        this.#dimensions = new Set([data.dimension]);
      }

      this.#chunks = new Map(Object.entries(data.chunks));

      // 兼容旧格式的向量 key（旧格式无维度前缀）
      const vectorEntries = Object.entries(data.vectors) as [string, number[]][];
      const upgradedVectors: Array<[string, Float32Array]> = [];
      for (const [key, arr] of vectorEntries) {
        const vec = new Float32Array(arr);
        if (key.includes(":")) {
          // 新格式: "384:src/auth.ts:42"
          upgradedVectors.push([key, vec]);
        } else {
          // 旧格式: "src/auth.ts:42" → 升级为 "dim:src/auth.ts:42"
          upgradedVectors.push([vecKey(vec.length, key), vec]);
        }
      }

      this.#vectors = new Map(upgradedVectors);
      return true;
    } catch {
      return false;
    }
  }
}

/** Cosine 相似度 */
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