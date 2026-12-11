/**
 * 模型配置持久化测试（命令行版与 CodeDash 共用同一份配置的基础）
 *
 * 关键不变量：
 *   1. saveLlmConfig 写出的 llm.json 能被 loadConfig 读回（切换模型后重启不丢）
 *   2. 环境变量优先于磁盘文件（CI / 临时覆盖不能被旧值压住）
 *   3. config.json 里的思考强度与输出上限也会被载入（命令行要沿用桌面端行为）
 *
 * 必须在导入 config 之前指定 UDASH_CONFIG_DIR —— 目录常量在模块加载时就算好了。
 * node --test 每个文件独立进程，所以这里的临时目录不会影响其它测试。
 *
 * 运行: npx tsx --test test/config-llm.test.ts
 */

import { test, describe } from "node:test";
import assert from "node:assert";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "udash-llm-config-"));
process.env.UDASH_CONFIG_DIR = dir;
delete process.env.UDASH_LLM_URL;
delete process.env.UDASH_LLM_KEY;
delete process.env.UDASH_LLM_MODEL;

const { config, loadConfig, saveLlmConfig } = await import("../src/config.js");

const llmFile = path.join(dir, "llm.json");
const configFile = path.join(dir, "config.json");

describe("模型凭据持久化", () => {
  test("saveLlmConfig 写盘，loadConfig 能读回", () => {
    config.llm.baseUrl = "https://api.deepseek.com/v1";
    config.llm.apiKey = "sk-from-desktop";
    config.llm.model = "deepseek-flash";
    saveLlmConfig();

    const written = JSON.parse(fs.readFileSync(llmFile, "utf-8"));
    assert.equal(written.apiKey, "sk-from-desktop");

    // 模拟进程重启：内存里换掉，再从磁盘载入
    config.llm.baseUrl = "https://api.openai.com/v1";
    config.llm.apiKey = "";
    config.llm.model = "gpt-4o";
    loadConfig();

    assert.equal(config.llm.baseUrl, "https://api.deepseek.com/v1");
    assert.equal(config.llm.apiKey, "sk-from-desktop");
    assert.equal(config.llm.model, "deepseek-flash");
  });

  test("环境变量优先于 llm.json", () => {
    process.env.UDASH_LLM_KEY = "sk-from-env";
    process.env.UDASH_LLM_MODEL = "model-from-env";
    config.llm.apiKey = "";
    config.llm.model = "";
    loadConfig();

    assert.equal(config.llm.apiKey, "sk-from-env");
    assert.equal(config.llm.model, "model-from-env");

    delete process.env.UDASH_LLM_KEY;
    delete process.env.UDASH_LLM_MODEL;
  });

  test("llm.json 内容损坏时保持当前值且不抛错", () => {
    const before = config.llm.model;
    fs.writeFileSync(llmFile, "{ 这不是合法 JSON", "utf-8");
    assert.doesNotThrow(() => loadConfig());
    assert.equal(config.llm.model, before);

    // 复原，避免影响后续用例
    config.llm.baseUrl = "https://api.deepseek.com/v1";
    config.llm.apiKey = "sk-from-desktop";
    config.llm.model = "deepseek-flash";
    saveLlmConfig();
  });

  test("llm.json 带 BOM 也能解析（记事本 / PowerShell 写的文件常见）", () => {
    fs.writeFileSync(
      llmFile,
      "\uFEFF" + JSON.stringify({ apiKey: "sk-bom", model: "bom-model" }),
      "utf-8",
    );
    config.llm.apiKey = "";
    config.llm.model = "";
    loadConfig();
    assert.equal(config.llm.apiKey, "sk-bom");
    assert.equal(config.llm.model, "bom-model");
  });
});

describe("非敏感设置沿用桌面端", () => {
  test("config.json 里的思考强度与输出上限会被载入", () => {
    fs.writeFileSync(
      configFile,
      JSON.stringify({ reasoningEffort: "low", llmMaxTokens: 4096 }),
      "utf-8",
    );
    loadConfig();
    assert.equal(config.llm.reasoningEffort, "low");
    assert.equal(config.llm.maxTokens, 4096);
  });

  test("非法/缺失字段回落到默认值而不是写坏配置", () => {
    fs.writeFileSync(configFile, JSON.stringify({ llmMaxTokens: -1 }), "utf-8");
    loadConfig();
    // 负数被忽略：保持上一次生效的正值
    assert.ok(config.llm.maxTokens > 0);
  });
});
