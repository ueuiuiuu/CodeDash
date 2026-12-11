/**
 * DeepSeek Files API 客户端（图片上传）
 *
 * 上传后的 `file_id` 可以直接放进对话的 user content 里：
 *   { role: "user", content: [
 *       { type: "text", text: "..." },
 *       { type: "file", file_id: "file-api-xxxx" }
 *   ] }
 *
 * 为什么走 Files API 而不是把图片 base64 塞进请求体：
 *   - 内联图片算进 48 MiB 的**请求体**上限，且单图 32 MiB；Files API 单图可到 64 MiB
 *   - 同一张图在多轮/多次运行里复用时不重复上传
 *   - base64 走 JSON-RPC（stdio）传输会成倍放大本地开销
 *
 * 接口依据：api-docs.deepseek.com/guides/files_api
 *   POST   /files              multipart：file + purpose=user_data
 *   GET    /files              ?after&limit&order&purpose
 *   GET    /files/{id}
 *   DELETE /files/{id}
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { config } from "../config.js";
import { deepseekApiRoot } from "../deepseek/api-base.js";

/** 服务端返回的文件对象（只声明用得到的字段，snake_case 由这里转成 camelCase） */
export type DeepSeekFile = {
  id: string;
  filename: string;
  bytes: number;
  /** Unix 秒 */
  createdAt: number;
  purpose: string;
  /** 仅在设置了有效期时存在（Unix 秒） */
  expiresAt?: number;
};

type RawFile = {
  id?: string;
  filename?: string;
  bytes?: number;
  created_at?: number;
  purpose?: string;
  expires_at?: number;
};

/** Files API 上限：64 MiB */
const MAX_UPLOAD_BYTES = 64 * 1024 * 1024;
/** 官方要求上传在 10 分钟内完成；这里留一点余量给慢网 */
const UPLOAD_TIMEOUT_MS = 10 * 60 * 1000;
/** 列表/查询/删除这类小请求 */
const META_TIMEOUT_MS = 20_000;

const ALLOWED_EXT = new Set([".jpg", ".jpeg", ".png", ".gif", ".webp"]);

function mimeOf(localPath: string): string {
  const ext = path.extname(localPath).toLowerCase();
  switch (ext) {
    case ".png":
      return "image/png";
    case ".gif":
      return "image/gif";
    case ".webp":
      return "image/webp";
    default:
      return "image/jpeg";
  }
}

function toFile(raw: RawFile): DeepSeekFile {
  return {
    id: String(raw.id ?? ""),
    filename: String(raw.filename ?? ""),
    bytes: Number(raw.bytes ?? 0),
    createdAt: Number(raw.created_at ?? 0),
    purpose: String(raw.purpose ?? "user_data"),
    ...(raw.expires_at ? { expiresAt: Number(raw.expires_at) } : {}),
  };
}

/** 统一的请求入口：带超时、把 HTTP 错误连同响应正文一起抛出来 */
async function request(
  pathname: string,
  init: RequestInit,
  timeoutMs: number,
): Promise<unknown> {
  const apiKey = config.llm.apiKey;
  if (!apiKey) throw new Error("未配置 DeepSeek API Key，无法使用图片上传");

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(`${deepseekApiRoot()}${pathname}`, {
      ...init,
      headers: {
        Authorization: `Bearer ${apiKey}`,
        ...(init.headers ?? {}),
      },
      signal: controller.signal,
    });
    if (!res.ok) {
      // 限流、额度、格式不支持的区别都在正文里，丢掉就只能看到 400
      const text = await res.text().catch(() => "");
      throw new Error(`Files API 返回 HTTP ${res.status}${text ? `：${text.slice(0, 300)}` : ""}`);
    }
    try {
      return await res.json();
    } catch {
      throw new Error("Files API 返回的不是合法 JSON");
    }
  } catch (err) {
    if (err instanceof Error && err.name === "AbortError") {
      throw new Error(`请求超时（${Math.round(timeoutMs / 1000)}s）`);
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 上传一张本地图片，返回服务端的文件对象。
 *
 * 在发请求之前先做本地校验（存在、是文件、格式、大小），
 * 免得把明显不合法的文件传上去换一个看不懂的 400。
 */
export async function uploadImageFile(localPath: string): Promise<DeepSeekFile> {
  const ext = path.extname(localPath).toLowerCase();
  if (!ALLOWED_EXT.has(ext)) {
    throw new Error(`不支持的图片格式：${ext || "（无扩展名）"}，仅支持 JPEG / PNG / GIF / WebP`);
  }

  let stat: fs.Stats;
  try {
    stat = fs.statSync(localPath);
  } catch {
    throw new Error(`文件不存在或不可读：${localPath}`);
  }
  if (!stat.isFile()) throw new Error(`不是文件：${localPath}`);
  if (stat.size > MAX_UPLOAD_BYTES) {
    throw new Error(`图片超过 64 MiB 上限（${(stat.size / 1024 / 1024).toFixed(1)} MiB）`);
  }

  const form = new FormData();
  form.append("purpose", "user_data");
  // 用 Uint8Array 而不是 Buffer：Node 的 fetch/Blob 对前者的类型更稳
  form.append("file", new Blob([new Uint8Array(fs.readFileSync(localPath))], { type: mimeOf(localPath) }), path.basename(localPath));

  const json = (await request("/files", { method: "POST", body: form }, UPLOAD_TIMEOUT_MS)) as RawFile;
  const file = toFile(json);
  if (!file.id) throw new Error("Files API 没有返回 file_id");
  return file;
}

/** 列出已上传的文件（默认最近优先） */
export async function listFiles(
  opts: { limit?: number; order?: "asc" | "desc"; after?: string } = {},
): Promise<{ files: DeepSeekFile[]; hasMore: boolean; lastId: string | null }> {
  const qs = new URLSearchParams();
  qs.set("limit", String(Math.min(1000, Math.max(1, Number(opts.limit) || 100))));
  qs.set("order", opts.order ?? "desc");
  qs.set("purpose", "user_data");
  if (opts.after) qs.set("after", opts.after);

  const json = (await request(`/files?${qs.toString()}`, { method: "GET" }, META_TIMEOUT_MS)) as {
    data?: RawFile[];
    has_more?: boolean;
    last_id?: string;
  };
  return {
    files: (json.data ?? []).map(toFile),
    hasMore: json.has_more === true,
    lastId: json.last_id ?? null,
  };
}

/** 查询单个文件的信息 */
export async function getFile(fileId: string): Promise<DeepSeekFile> {
  const json = (await request(`/files/${encodeURIComponent(fileId)}`, { method: "GET" }, META_TIMEOUT_MS)) as RawFile;
  return toFile(json);
}

/** 删除一个文件；已不存在时返回 false 而不是抛错 */
export async function deleteFile(fileId: string): Promise<boolean> {
  try {
    const json = (await request(
      `/files/${encodeURIComponent(fileId)}`,
      { method: "DELETE" },
      META_TIMEOUT_MS,
    )) as { deleted?: boolean };
    return json?.deleted === true;
  } catch {
    // 清理孤儿文件属于尽力而为：删不掉不该让 UI 报错
    return false;
  }
}
