/**
 * 会话持久化 — JSON 文件读写
 *
 * 存储格式: sessions/<sessionId>.json
 * 每个会话一个文件，包含完整的 Session 对象。
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { config } from "../config.js";
import type { Session, SessionOrigin } from "../types.js";
import { randomUUID } from "node:crypto";

/**
 * 把任意来源值收敛成 SessionOrigin。
 *
 * 老会话文件（来源字段上线前写的）里没有这个字段，一律按 chat 处理 ——
 * 不能因为"没标记"就把用户自己的历史对话判成评测跑批的产物。
 */
export function normalizeSessionOrigin(value: unknown): SessionOrigin {
  return value === "eval" ? "eval" : "chat";
}

export class SessionStore {
  #dir: string;

  constructor(dir?: string) {
    this.#dir = dir ?? config.session.dir;
    fs.mkdirSync(this.#dir, { recursive: true });
  }

  /** 创建新会话 */
  create(
    workspaceRoot?: string,
    compressionMode?: "async" | "sync" | "manual",
    origin?: SessionOrigin,
  ): Session {
    const session: Session = {
      id: randomUUID(),
      state: "idle",
      turns: [],
      tasks: [],
      workspaceRoot,
      compressionMode: compressionMode ?? "async",
      // 不传就是用户对话：评测跑批必须显式声明 eval，免得悄悄污染用户的会话列表
      origin: origin ?? "chat",
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
    this.save(session);
    return session;
  }

  /** 按 ID 加载会话 */
  load(id: string): Session | null {
    const filePath = this.#filePath(id);
    if (!fs.existsSync(filePath)) return null;
    const raw = fs.readFileSync(filePath, "utf-8");
    return JSON.parse(raw) as Session;
  }

  /** 持久化会话 */
  save(session: Session): void {
    const filePath = this.#filePath(session.id);
    fs.writeFileSync(filePath, JSON.stringify(session, null, 2), "utf-8");
  }

  /** 列出所有会话 ID */
  listIds(): string[] {
    const files = fs.readdirSync(this.#dir);
    return files
      .filter((f) => f.endsWith(".json"))
      .map((f) => f.replace(/\.json$/, ""));
  }

  /** 删除会话 */
  delete(id: string): boolean {
    const filePath = this.#filePath(id);
    if (!fs.existsSync(filePath)) return false;
    fs.unlinkSync(filePath);
    // 同时删除索引文件
    for (const suffix of [".tasklayer.json", ".turnlayer.json"]) {
      const idxPath = path.join(this.#dir, `${id}${suffix}`);
      try { fs.unlinkSync(idxPath); } catch {}
    }
    return true;
  }

  /** 保存两层索引到磁盘 */
  saveIndexes(
    id: string,
    taskLayerData: object,
    turnLayerData: object,
  ): void {
    const taskPath = path.join(this.#dir, `${id}.tasklayer.json`);
    const turnPath = path.join(this.#dir, `${id}.turnlayer.json`);
    fs.writeFileSync(taskPath, JSON.stringify(taskLayerData), "utf-8");
    fs.writeFileSync(turnPath, JSON.stringify(turnLayerData), "utf-8");
  }

  /** 从磁盘加载两层索引，不存在时返回 null */
  loadIndexes(id: string): { taskLayerData: object; turnLayerData: object } | null {
    const taskPath = path.join(this.#dir, `${id}.tasklayer.json`);
    const turnPath = path.join(this.#dir, `${id}.turnlayer.json`);
    if (!fs.existsSync(taskPath) || !fs.existsSync(turnPath)) return null;
    const taskLayerData = JSON.parse(fs.readFileSync(taskPath, "utf-8"));
    const turnLayerData = JSON.parse(fs.readFileSync(turnPath, "utf-8"));
    return { taskLayerData, turnLayerData };
  }

  #filePath(id: string): string {
    return path.join(this.#dir, `${id}.json`);
  }
}