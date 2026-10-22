/**
 * 联网工具（web_search / web_read_page）测试
 *
 * 只覆盖不依赖网络的纯逻辑，避免测试需要真实 API Key 或发出真实请求：
 *   1. 工具端点地址的推导 —— 用户填的 baseUrl 可能带 /v1、不带 /v1、结尾多个斜杠，
 *      三种写法都必须落到同一个 /v1/tools/*；配了代理前缀时前缀不能丢。
 *   2. 搜索结果的文本化 —— 优先用 summary（给模型读的长摘要），没有才退回 snippet；
 *      空结果要给可执行的建议而不是一句"无结果"。
 *   3. 开关关闭时工具必须直接拒绝（兜底：即便调用方绕过工具面，也不该发网络请求）。
 *
 * 运行: npx tsx --test test/web-tools.test.ts
 */

import { test, describe } from "node:test";
import assert from "node:assert";
import {
  buildWebToolUrl,
  formatSearchResults,
  isWebToolName,
  webSearchTool,
  WEB_TOOL_NAMES,
} from "../src/tools/builtins/web-tools.js";
import { config } from "../src/config.js";

describe("联网工具端点地址", () => {
  test("从 DeepSeek 的 /v1 base 推导出工具端点", () => {
    assert.equal(
      buildWebToolUrl("search", "https://api.deepseek.com/v1"),
      "https://api.deepseek.com/v1/tools/search",
    );
    assert.equal(
      buildWebToolUrl("fetch", "https://api.deepseek.com/v1"),
      "https://api.deepseek.com/v1/tools/fetch",
    );
  });

  test("裸域名与结尾多斜杠都能归一化", () => {
    assert.equal(
      buildWebToolUrl("search", "https://api.deepseek.com"),
      "https://api.deepseek.com/v1/tools/search",
    );
    assert.equal(
      buildWebToolUrl("search", "https://api.deepseek.com/v1///"),
      "https://api.deepseek.com/v1/tools/search",
    );
  });

  test("代理地址保留前缀", () => {
    assert.equal(
      buildWebToolUrl("search", "https://proxy.example.com/deepseek/v1"),
      "https://proxy.example.com/deepseek/v1/tools/search",
    );
  });

  test("空 baseUrl 回落到 DeepSeek 官方地址", () => {
    assert.equal(buildWebToolUrl("fetch", ""), "https://api.deepseek.com/v1/tools/fetch");
  });
});

describe("搜索结果文本化", () => {
  test("空结果给出可执行的下一步建议", () => {
    const text = formatSearchResults("不存在的关键词", { results: [] });
    assert.match(text, /没有搜到/);
    assert.match(text, /web_read_page/);
  });

  test("优先使用 summary，而不是 snippet", () => {
    const text = formatSearchResults("langfuse", {
      results: [
        {
          title: "Langfuse 文档",
          url: "https://langfuse.com/docs",
          snippet: "短摘要",
          summary: "这是一段给模型读的长摘要",
          site_name: "langfuse.com",
          date: "2026-10-01T00:00:00Z",
        },
      ],
    });
    assert.match(text, /Langfuse 文档/);
    assert.match(text, /https:\/\/langfuse\.com\/docs/);
    assert.match(text, /长摘要/);
    assert.ok(!text.includes("短摘要"), "有 summary 时不该再拼 snippet");
    // 站点与日期作为元信息保留（日期只取到天）
    assert.match(text, /langfuse\.com/);
    assert.match(text, /2026-10-01/);
  });

  test("没有 summary 时退回 snippet", () => {
    const text = formatSearchResults("q", {
      results: [{ title: "t", url: "https://a.example", snippet: "只有短摘要" }],
    });
    assert.match(text, /只有短摘要/);
  });

  test("字段缺失也不会渲染出 undefined", () => {
    const text = formatSearchResults("q", { results: [{}] });
    assert.ok(!text.includes("undefined"));
    assert.match(text, /无标题/);
  });
});

describe("工具名与开关", () => {
  test("isWebToolName 只认这两个名字", () => {
    assert.equal(WEB_TOOL_NAMES.length, 2);
    for (const n of WEB_TOOL_NAMES) assert.equal(isWebToolName(n), true);
    assert.equal(isWebToolName("WebFetch"), false);
    assert.equal(isWebToolName("web_search_extra"), false);
  });

  test("开关关闭时直接拒绝，不发请求", async () => {
    const original = config.web.enabled;
    config.web.enabled = false;
    try {
      const res = await webSearchTool.execute({ query: "任意关键词" });
      assert.equal(res.success, false);
      assert.match(String(res.error), /联网工具已在设置中关闭/);
    } finally {
      config.web.enabled = original;
    }
  });

  test("空 query 在发请求前就被拦下", async () => {
    const res = await webSearchTool.execute({ query: "   " });
    assert.equal(res.success, false);
    assert.match(String(res.error), /query 必填/);
  });
});
