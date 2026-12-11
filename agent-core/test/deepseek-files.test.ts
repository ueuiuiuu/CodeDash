/**
 * 图片输入相关测试
 *
 * 覆盖三块不需要网络的逻辑：
 *   1. DeepSeek 根地址推导（/files 与 /v1/tools/* 共用同一套规则）
 *   2. 上传前的本地校验（格式、存在性）—— 必须在发请求之前就失败
 *   3. 多模态消息体原样透传（content 数组不能被改写，file 块尤其不能被丢掉）
 *
 * 运行: npx tsx --test test/deepseek-files.test.ts
 */

import { test, describe } from "node:test";
import assert from "node:assert";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { deepseekApiRoot } from "../src/deepseek/api-base.js";
import { uploadImageFile } from "../src/files/deepseek-files.js";
import { LlmClient } from "../src/llm/client.js";

describe("DeepSeek 根地址推导", () => {
  test("带 /v1 的 baseUrl 去掉 /v1", () => {
    assert.equal(deepseekApiRoot("https://api.deepseek.com/v1"), "https://api.deepseek.com");
  });

  test("裸域名保持不变", () => {
    assert.equal(deepseekApiRoot("https://api.deepseek.com"), "https://api.deepseek.com");
  });

  test("结尾多斜杠归一化", () => {
    assert.equal(deepseekApiRoot("https://api.deepseek.com/v1///"), "https://api.deepseek.com");
  });

  test("网关路径前缀保留", () => {
    assert.equal(deepseekApiRoot("https://gw.example.com/deepseek/v1"), "https://gw.example.com/deepseek");
  });

  test("空值回落到官方地址", () => {
    assert.equal(deepseekApiRoot(""), "https://api.deepseek.com");
  });
});

describe("上传前的本地校验", () => {
  test("不支持的扩展名在发请求前就被拒绝", async () => {
    await assert.rejects(() => uploadImageFile("/tmp/whatever.txt"), /不支持的图片格式/);
  });

  test("文件不存在时报可读错误", async () => {
    await assert.rejects(
      () => uploadImageFile(path.join(os.tmpdir(), "definitely-missing-udash.png")),
      /文件不存在/,
    );
  });

  test("目录当成文件上传会被拒绝", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "udash-img-dir-"));
    // 扩展名合法但是目录：要先过扩展名检查，再被 isFile 拦下
    const asPng = path.join(dir, "folder.png");
    fs.mkdirSync(asPng);
    await assert.rejects(() => uploadImageFile(asPng), /不是文件/);
  });
});

describe("多模态消息体透传", () => {
  test("文字 + file 块原样进入请求体", () => {
    const content = [
      { type: "text" as const, text: "这张图里是什么？" },
      { type: "file" as const, file_id: "file-api-abcdef" },
    ];
    const body = new LlmClient().buildRequestBody([{ role: "user", content }], undefined, true);
    const messages = body.messages as Array<{ role: string; content: unknown }>;
    assert.deepEqual(messages[0].content, content);
  });

  test("只带图片（没有文本块）也不报错", () => {
    const content = [{ type: "file" as const, file_id: "file-api-only" }];
    const body = new LlmClient().buildRequestBody([{ role: "user", content }], undefined, true);
    const messages = body.messages as Array<{ content: unknown }>;
    assert.deepEqual(messages[0].content, content);
  });
});
