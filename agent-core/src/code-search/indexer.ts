/**
 * CodeIndexer — 编排 scan → chunk → embed → store
 *
 * 生命周期:
 *   1. buildIndex() — 全量构建（不清除已有索引，不同模型向量共存）
 *   2. incrementalUpdate() — 增量更新 (定时触发)
 *   3. search(query) — 语义搜索（自动按查询向量维度匹配）
 *
 * 多模型共存: 同一项目可同时持有 384 维（本地）和 1536 维（远程）索引。
 */

import { scanFiles, scanInfoFiles, buildMerkleTree, diffMerkle } from "./scanner.js";
import { chunkFiles, chunkInfoFiles } from "./chunker.js";
import { VectorStore } from "./vector-store.js";
import {
  checkModelCompatible,
  createMeta,
  loadMeta,
  currentModelInfo,
  deleteIndex,
} from "./model-lock.js";
import { getEmbedding } from "../llm/embedding.js";
import type { CodeChunk, CodeSearchResult, IndexProgress } from "./types.js";
import type { ProjectType } from "../types.js";

export type { CodeSearchResult, IndexProgress };

export class CodeIndexer {
  #store: VectorStore;
  #workspaceRoot: string;
  #projectType: ProjectType;
  #isBuilding = false;
  #buildPromise: Promise<void> | null = null;
  #onProgress: ((p: IndexProgress) => void) | null = null;

  constructor(workspaceRoot: string, projectType: ProjectType = "standard") {
    this.#workspaceRoot = workspaceRoot;
    this.#projectType = projectType;
    this.#store = new VectorStore(workspaceRoot);

    // 尝试恢复已有索引
    this.#store.load();
  }

  get ready(): boolean {
    return this.#store.size > 0;
  }

  setProgressCallback(cb: ((p: IndexProgress) => void) | null): void {
    this.#onProgress = cb;
  }

  #notify(phase: IndexProgress["phase"], percent: number, currentFile?: string): void {
    this.#onProgress?.({ phase, percent, currentFile, model: this.#currentModel });
  }

  #currentModel: IndexProgress["model"] = undefined;

  /**
   * 全量构建索引（多模型追加模式）。
   * - 当前模型未索引过（new）→ 全量构建，累加到已有索引
   * - 当前模型已索引过（ok）→ 跳过（但会验证向量实际存在）
   */
  async buildIndex(): Promise<{ ok: boolean; error?: string }> {
    const compat = checkModelCompatible(this.#workspaceRoot);
    if (compat.status === "error") {
      return { ok: false, error: compat.reason };
    }

    if (compat.status === "ok") {
      // 当前模型已索引过 — 验证实际向量是否存在
      // 场景：meta 中记录了模型但向量库中无对应维度的数据（维度变更/数据丢失）
      const current = currentModelInfo();
      if (current) {
        const actualDim = await this.#probeCurrentDim();
        if (actualDim !== null && !this.#store.hasDimension(actualDim)) {
          // 当前模型的实际输出维度在向量库中不存在 → 清除旧索引后重建
          process.stderr.write(
            `[code-indexer] model "${current.name}" (dim=${actualDim}) has no vectors in store, clearing stale index and rebuilding...\n`,
          );
          // 清理内存和磁盘上的旧索引数据，避免陈旧数据残留
          this.#store.clear();
          deleteIndex(this.#workspaceRoot);
        } else {
          return { ok: true };
        }
      } else {
        return { ok: true };
      }
    }

    // status === "new" 或向量缺失 → 全量构建
    process.stderr.write(`[code-indexer] new model detected, adding to existing index...\n`);

    // 防止并发构建
    if (this.#isBuilding && this.#buildPromise) {
      await this.#buildPromise;
      return { ok: true };
    }

    this.#isBuilding = true;
    this.#buildPromise = this.#doBuild();

    try {
      await this.#buildPromise;
    } finally {
      this.#isBuilding = false;
      this.#buildPromise = null;
    }

    return { ok: true };
  }

  async #doBuild(): Promise<void> {
    const root = this.#workspaceRoot;
    this.#currentModel = currentModelInfo() ?? undefined;

    // Step 1: 扫描
    this.#notify("scanning", 0);
    const isDocMode = this.#projectType === "info" || this.#projectType === "learn";
    const files = isDocMode ? scanInfoFiles(root) : scanFiles(root);
    this.#notify("scanning", 20, `${files.length} files found`);

    // Step 2: Merkle 树
    const { fileHashes } = buildMerkleTree(root, files);

    // Step 3: 分块
    this.#notify("chunking", 40);
    const { chunks } = isDocMode ? chunkInfoFiles(files, root) : chunkFiles(files, root);
    this.#notify("chunking", 60, `${chunks.length} chunks`);

    if (chunks.length === 0) {
      this.#notify("done", 100);
      return;
    }

    // Step 4: 向量化
    this.#notify("embedding", 70);
    let dim = 0;
    let embedded = 0;

    for (let i = 0; i < chunks.length; i++) {
      const chunk = chunks[i];
      try {
        const vec = await getEmbedding(chunk.content);
        chunk.vector = vec;
        dim = vec.length;
        embedded++;
      } catch {
        // 单个 chunk 失败不影响整体
      }
      // 每 20 块让出事件循环并推送进度
      if (i % 20 === 19) {
        const pct = 70 + Math.floor((i / chunks.length) * 15);
        this.#notify("embedding", pct, `${embedded}/${chunks.length} embedded`);
        await new Promise((r) => setTimeout(r, 5));
      }
    }
    this.#notify("embedding", 85, `${embedded}/${chunks.length} embedded`);

    // Step 5: 存储 — 不清除已有数据，追加写入（多维度共存）
    this.#notify("storing", 95);

    for (const chunk of chunks) {
      if (chunk.vector) {
        this.#store.set(chunk, chunk.vector);
      }
    }

    // 持久化
    this.#store.persist();
    createMeta(root, dim, fileHashes);

    this.#notify("done", 100);
  }

  /**
   * 增量更新 — 仅处理修改/新增/删除的文件。
   */
  async incrementalUpdate(): Promise<void> {
    const root = this.#workspaceRoot;
    const meta = loadMeta(root);
    if (!meta) {
      // 无元数据，走全量构建
      await this.buildIndex();
      return;
    }

    // 当前模型尚未索引 → 全量构建
    const compat = checkModelCompatible(root);
    if (compat.status === "new") {
      await this.buildIndex();
      return;
    }

    if (compat.status === "error") {
      process.stderr.write(`[code-indexer] no embedding backend, skipping incremental update\n`);
      return;
    }

    // 扫描当前文件
    const isDocMode = this.#projectType === "info" || this.#projectType === "learn";
    const currentFiles = isDocMode ? scanInfoFiles(root) : scanFiles(root);

    // diff
    const { changed, deleted } = diffMerkle(meta.fileHashes, currentFiles, root);

    if (changed.length === 0 && deleted.length === 0) {
      return; // 无变更
    }

    // 删除旧条目（所有维度的向量 + 元数据）
    for (const deletedFile of deleted) {
      this.#store.deleteByFile(deletedFile);
      delete meta.fileHashes[deletedFile];
    }

    // 重新分块 + 向量化变更文件
    if (changed.length > 0) {
      const { chunks } = isDocMode ? chunkInfoFiles(changed, root) : chunkFiles(changed, root);

      // 删除这些文件的旧 chunk（所有维度）
      for (const changedFile of changed) {
        this.#store.deleteByFile(changedFile);
      }

      // 向量化并写入（当前模型维度）
      for (const chunk of chunks) {
        try {
          const vec = await getEmbedding(chunk.content);
          chunk.vector = vec;
          this.#store.set(chunk, vec);
        } catch {
          // 单个失败不影响
        }
      }

      // 更新文件哈希
      for (const relPath of changed) {
        const { fileHashes: newHashes } = buildMerkleTree(root, [relPath]);
        Object.assign(meta.fileHashes, newHashes);
      }
    }

    // 持久化
    this.#store.persist();
    meta.lastFullIndex = Date.now();
    const { saveMeta } = await import("./model-lock.js");
    saveMeta(root, meta);
  }

  /** 试探当前 embedding 模型的实际输出维度 */
  async #probeCurrentDim(): Promise<number | null> {
    try {
      const vec = await getEmbedding("probe");
      return vec.length;
    } catch {
      return null;
    }
  }

  /**
   * 语义搜索代码。
   * @param query 自然语言查询
   * @param topK 返回结果数
   */
  async search(query: string, topK: number = 10): Promise<CodeSearchResult[]> {
    if (!this.ready) {
      throw new Error("Index not built. Call buildIndex() first.");
    }

    const queryVec = await getEmbedding(query);
    return this.#store.search(queryVec, topK);
  }
}