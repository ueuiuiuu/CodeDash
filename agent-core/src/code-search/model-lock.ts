/**
 * Model Lock — 项目级嵌入模型追踪
 *
 * 一个项目可同时拥有多种嵌入模型的索引（如本地 384 维 + 远程 1536 维）。
 * 搜索时自动按当前模型维度匹配对应向量。
 */

import * as fs from "node:fs";
import * as path from "node:path";
import * as crypto from "node:crypto";
import { config } from "../config.js";
import type { IndexMeta } from "./types.js";

/** 索引存储基目录 */
function indexDir(): string {
  return path.join(config.session.dir, "..", ".code-index");
}

/** 工作区路径 → 目录名 (SHA-256 前 16 位) */
function workspaceKey(root: string): string {
  return crypto.createHash("sha256").update(root).digest("hex").slice(0, 16);
}

function metaPath(workspaceRoot: string): string {
  return path.join(indexDir(), workspaceKey(workspaceRoot), "meta.json");
}

export function vecStorePath(workspaceRoot: string): string {
  return path.join(indexDir(), workspaceKey(workspaceRoot), "vectors.json");
}

/** 读取现有元数据（兼容旧单模型格式） */
export function loadMeta(workspaceRoot: string): IndexMeta | null {
  try {
    const raw = fs.readFileSync(metaPath(workspaceRoot), "utf-8");
    const data = JSON.parse(raw);

    // 兼容旧格式: { modelSource, modelName, dimension } → { models: [...] }
    if (data.models === undefined && data.modelSource) {
      data.models = [{ source: data.modelSource, name: data.modelName, dimension: data.dimension }];
    }

    return data as IndexMeta;
  } catch {
    return null;
  }
}

/** 保存元数据 */
export function saveMeta(workspaceRoot: string, meta: IndexMeta): void {
  const dir = path.dirname(metaPath(workspaceRoot));
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(metaPath(workspaceRoot), JSON.stringify(meta, null, 2), "utf-8");
}

/** 获取当前激活的嵌入模型信息 */
export function currentModelInfo(): { source: "local" | "remote"; name: string } | null {
  if (config.localEmbedding.enabled) {
    return { source: "local", name: config.localEmbedding.model };
  }
  if (config.embedding.enabled) {
    return { source: "remote", name: config.embedding.model };
  }
  return null;
}

/**
 * 检查当前模型是否已索引。
 * 无元数据 → "new"
 * 当前模型已在 models[] 中 → "ok"
 * 当前模型不在 models[] 中（旧索引保留） → "new"
 */
export function checkModelCompatible(
  workspaceRoot: string,
): { status: "new" | "ok" } | { status: "error"; reason: string } {
  const meta = loadMeta(workspaceRoot);
  const current = currentModelInfo();

  if (!current) {
    return { status: "error", reason: "No embedding backend configured" };
  }

  if (!meta || !meta.models || meta.models.length === 0) {
    return { status: "new" };
  }

  const found = meta.models.find(
    (m) => m.source === current.source && m.name === current.name,
  );

  if (found) {
    return { status: "ok" };
  }

  // 当前模型未索引过 → 作为新模型
  return { status: "new" };
}

/**
 * 将当前模型记录到元数据（upsert: 已存在则更新维度，不存在则追加）。
 */
export function createMeta(workspaceRoot: string, dimension: number, fileHashes: Record<string, string>): IndexMeta {
  const current = currentModelInfo()!;
  const existing = loadMeta(workspaceRoot);

  const models = existing?.models ?? [];
  const idx = models.findIndex(
    (m) => m.source === current.source && m.name === current.name,
  );

  if (idx >= 0) {
    models[idx] = { source: current.source, name: current.name, dimension };
  } else {
    models.push({ source: current.source, name: current.name, dimension });
  }

  const meta: IndexMeta = {
    workspaceRoot,
    models,
    lastFullIndex: Date.now(),
    fileHashes,
  };
  saveMeta(workspaceRoot, meta);
  return meta;
}

/** 删除整个项目索引 */
export function deleteIndex(workspaceRoot: string): void {
  try {
    const dir = path.dirname(metaPath(workspaceRoot));
    if (fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  } catch {
    // ignore
  }
}