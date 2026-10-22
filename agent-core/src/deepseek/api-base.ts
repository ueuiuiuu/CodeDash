/**
 * DeepSeek API 的根地址推导
 *
 * 各接口分布在根的两种形态下：
 *   /files            —— Files API（图片上传）
 *   /v1/tools/*       —— 网页搜索 / 抓取
 *   /v1/chat/completions —— 对话（由 llm/client.ts 自己拼）
 *
 * 用户填的 baseUrl 通常带 /v1（`https://api.deepseek.com/v1`），也可能不带，
 * 或者指向一个网关。统一先去掉结尾的 /v1 得到"根"，再由各调用方拼自己的路径。
 */

import { config } from "../config.js";

/** 返回不带结尾 /v1 的根地址；留空时回落到 DeepSeek 官方地址 */
export function deepseekApiRoot(baseUrl: string = config.web.baseUrl || config.llm.baseUrl): string {
  const raw = String(baseUrl || "https://api.deepseek.com/v1")
    .trim()
    .replace(/\/+$/, "");
  return raw.replace(/\/v1$/i, "");
}
