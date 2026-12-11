/**
 * Embedding 客户端 — 调用 OpenAI 兼容 /v1/embeddings 接口 或 本地模型
 *
 * 优先级: localEmbedding.enabled > embedding.enabled > throw
 * 本地模型使用 @xenova/transformers，一次 load 一次 encode 后释放。
 * 仅在 config.embedding.enabled 或 config.localEmbedding.enabled 时触发。
 */

import { config } from "../config.js";

// ---- 本地模型惰性加载 ----

let _localPipeline: any = null;
let _localModelName: string | null = null;

async function getLocalPipeline(model: string): Promise<any> {
  if (_localPipeline && _localModelName === model) return _localPipeline;

  // 模型变了，释放旧 pipeline
  disposeLocalPipeline();

  const { pipeline, env } = await import("@xenova/transformers");

  // 设置 HF 镜像（解决国内网络不可达问题）
  if (config.localEmbedding.hfMirrorUrl) {
    env.remoteHost = config.localEmbedding.hfMirrorUrl;
    env.allowRemoteModels = true;
  }

  _localPipeline = await pipeline("feature-extraction", model, {
    revision: "main",
  });
  _localModelName = model;
  return _localPipeline;
}

function disposeLocalPipeline(): void {
  _localPipeline = null;
  _localModelName = null;
}

/** 本地模型编码 */
async function localEncode(text: string): Promise<Float32Array> {
  const model = config.localEmbedding.model;
  try {
    const pipe = await getLocalPipeline(model);
    const result = await pipe(text.slice(0, 8191), {
      pooling: "mean",
      normalize: true,
    });
    return new Float32Array(result.data);
  } catch (e) {
    const msg = (e as Error).message || String(e);
    if (msg.toLowerCase().includes("fetch") || msg.toLowerCase().includes("network")) {
      throw new Error(
        `本地向量模型加载失败（网络不可达，@xenova/transformers 无法从 HuggingFace 下载/校验模型文件）。` +
        `请确保首次使用本地模型时网络可访问 huggingface.co，下载缓存后即可离线使用。原始错误: ${msg}`
      );
    }
    throw new Error(`本地向量模型编码失败: ${msg}`);
  }
}

// ---- 外部 API 编码 ----

async function remoteEncode(text: string): Promise<Float32Array> {
  const baseUrl = config.embedding.baseUrl || config.llm.baseUrl;
  const apiKey = config.embedding.apiKey || config.llm.apiKey;

  if (!apiKey) throw new Error("No API key configured for embeddings");

  const url = `${baseUrl.replace(/\/+$/, "")}/embeddings`;

  const resp = await fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model: config.embedding.model,
      input: text.slice(0, 8191),
    }),
  });

  if (!resp.ok) {
    const err = await resp.text().catch(() => "");
    throw new Error(`Embedding API error ${resp.status}: ${err.slice(0, 200)}`);
  }

  const data = (await resp.json()) as {
    data: Array<{ embedding: number[] }>;
  };

  if (!data.data?.[0]?.embedding) {
    throw new Error("Empty embedding response");
  }

  return new Float32Array(data.data[0].embedding);
}

// ---- 主入口 (互斥) ----

/**
 * 将文本转为向量。
 * 互斥优先级: localEmbedding.enabled → embedding.enabled → throw
 * 本地模型失败时直接抛出，不降级到远程 API（避免未配置远程时的隐蔽 fetch 失败）。
 * 失败时抛出异常，由调用方 catch 后回退到纯 BM25。
 */
export async function getEmbedding(text: string): Promise<Float32Array> {
  if (config.localEmbedding.enabled) {
    return localEncode(text);
  }
  if (config.embedding.enabled) {
    return remoteEncode(text);
  }
  throw new Error("No embedding backend configured");
}

/** 释放本地模型，回收内存 */
export { disposeLocalPipeline };