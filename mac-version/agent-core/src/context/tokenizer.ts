/**
 * 简易 Token 估算器
 *
 * 使用字符数/3.5 的近似算法，避免依赖 tiktoken (体积大)。
 * 对于英文约 1 token ~ 4 字符，中文约 1 token ~ 1.5 字符。
 * 3.5 是一个保守的混合估算值。
 */

const CHARS_PER_TOKEN = 3.5;

/** 估算文本的 token 数 */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / CHARS_PER_TOKEN);
}

import { contentToStr, type Message } from "../types.js";

/** 估算消息数组的总 token 数 */
export function estimateMessageTokens(
  messages: Message[],
): number {
  let tokens = 0;
  for (const msg of messages) {
    tokens += estimateTokens(contentToStr(msg.content));
    if (msg.tool_calls) {
      for (const tc of msg.tool_calls) {
        tokens += estimateTokens(tc.function.arguments);
      }
    }
  }
  return tokens;
}