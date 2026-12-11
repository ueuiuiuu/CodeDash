/**
 * LLM 请求体的思考模式字段测试
 *
 * 这块的失败模式很隐蔽：字段名或取值写错时，DeepSeek 不会报错，只是**悄悄地**
 * 按默认强度跑，用户完全看不出来"我明明选了最强度"。所以把四种档位对应的
 * 请求体钉死。
 *
 * 参数依据（api-docs.deepseek.com/guides/thinking_mode）：
 *   关闭 → {"thinking": {"type": "disabled"}}
 *   强度 → thinking 开启 + reasoning_effort: low | high | max
 *
 * 运行: npx tsx --test test/llm-reasoning.test.ts
 */

import { test, describe, beforeEach } from "node:test";
import assert from "node:assert";
import { LlmClient } from "../src/llm/client.js";
import { config, type ReasoningEffort } from "../src/config.js";
import type { Message } from "../src/types.js";

const messages: Message[] = [{ role: "user", content: "hi" }];

function bodyFor(effort: ReasoningEffort): Record<string, unknown> {
  config.llm.reasoningEffort = effort;
  return new LlmClient().buildRequestBody(messages, undefined, true);
}

describe("思考模式的请求体字段", () => {
  const original = config.llm.reasoningEffort;

  beforeEach(() => {
    config.llm.reasoningEffort = original;
  });

  test("high：开启思考并带 reasoning_effort=high", () => {
    const body = bodyFor("high");
    assert.deepEqual(body.thinking, { type: "enabled" });
    assert.equal(body.reasoning_effort, "high");
  });

  test("low / max 原样透传", () => {
    assert.equal(bodyFor("low").reasoning_effort, "low");
    assert.equal(bodyFor("max").reasoning_effort, "max");
  });

  test("off：只关思考，不发 reasoning_effort", () => {
    const body = bodyFor("off");
    assert.deepEqual(body.thinking, { type: "disabled" });
    assert.equal("reasoning_effort" in body, false);
  });

  test("默认值是 high，与服务端默认一致", () => {
    // 不改任何配置，直接用默认 config
    const body = new LlmClient().buildRequestBody(messages, undefined, true);
    assert.deepEqual(body.thinking, { type: "enabled" });
    assert.equal(body.reasoning_effort, "high");
  });

  test("max_tokens 取配置值（默认已从 4096 提到 8192）", () => {
    const body = bodyFor("high");
    assert.equal(body.max_tokens, config.llm.maxTokens);
    assert.ok(config.llm.maxTokens >= 8192, `实际 ${config.llm.maxTokens}`);
  });

  test("非流式请求同样带思考字段", () => {
    config.llm.reasoningEffort = "low";
    const body = new LlmClient().buildRequestBody(messages, undefined, false);
    assert.deepEqual(body.thinking, { type: "enabled" });
    assert.equal(body.reasoning_effort, "low");
    assert.equal(body.stream, false);
  });

  test("关掉思考后 temperature 仍然照常发送（思考模式下服务端会忽略它，但不报错）", () => {
    const body = bodyFor("high");
    assert.equal(body.temperature, config.llm.temperature);
    const offBody = bodyFor("off");
    assert.equal(offBody.temperature, config.llm.temperature);
  });
});
