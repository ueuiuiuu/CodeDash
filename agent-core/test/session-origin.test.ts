/**
 * 会话来源（origin）测试
 *
 * 为什么需要：评测跑批创建的会话不能出现在用户自己的会话列表里，
 * 否则用户分不清哪条是自己聊的、哪条是机器跑的。RPC 层的过滤
 * （session/list 默认排除 eval）依赖这里的不变量：
 *   1. 不传 origin 一律落成 chat —— 用户对话永远不该被误标成 eval；
 *   2. 显式传 eval 能落盘，重新加载后仍然保留；
 *   3. 老会话文件（origin 字段上线前写的）读出来按 chat 处理，
 *      不能因为"没标记"就把用户自己的历史对话判成跑批产物。
 *
 * 运行: npx tsx --test test/session-origin.test.ts
 * 不依赖 LLM、不碰真实会话目录（每个用例用独立的临时目录）。
 */

import { test, describe } from "node:test";
import assert from "node:assert";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { SessionStore, normalizeSessionOrigin } from "../src/session/session-store.js";

function tempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "udash-session-origin-"));
}

describe("会话来源 origin", () => {
  test("不传 origin 时默认 chat", () => {
    const store = new SessionStore(tempDir());
    const s = store.create();
    assert.equal(s.origin, "chat");
  });

  test("显式 eval 会落盘，重新加载后仍然保留", () => {
    const store = new SessionStore(tempDir());
    const s = store.create("/work/a", "sync", "eval");
    const loaded = store.load(s.id);
    assert.equal(loaded?.origin, "eval");
    // 记忆模式与来源是两个独立维度，不能互相覆盖
    assert.equal(loaded?.compressionMode, "sync");
  });

  test("老会话文件没有 origin 字段时读出来是 undefined，归一化后是 chat", () => {
    const dir = tempDir();
    const store = new SessionStore(dir);
    const legacy = {
      id: "legacy-session",
      state: "idle",
      turns: [],
      tasks: [],
      createdAt: 1,
      updatedAt: 1,
      compressionMode: "async",
    };
    fs.writeFileSync(path.join(dir, "legacy-session.json"), JSON.stringify(legacy), "utf-8");

    const loaded = store.load("legacy-session");
    assert.equal(loaded?.origin, undefined);
    assert.equal(normalizeSessionOrigin(loaded?.origin), "chat");
  });

  test("listIds 会同时列出用户会话与跑批会话（过滤发生在 RPC 层）", () => {
    const store = new SessionStore(tempDir());
    const chat = store.create();
    const evalSession = store.create(undefined, "async", "eval");
    const ids = store.listIds();
    assert.ok(ids.includes(chat.id));
    assert.ok(ids.includes(evalSession.id));
  });

  test("normalizeSessionOrigin 只认精确的 eval", () => {
    assert.equal(normalizeSessionOrigin("eval"), "eval");
    assert.equal(normalizeSessionOrigin("chat"), "chat");
    assert.equal(normalizeSessionOrigin(undefined), "chat");
    // 不做大小写/类型上的猜测：拿不准就按用户对话处理，宁可多列也不误藏
    assert.equal(normalizeSessionOrigin("EVAL"), "chat");
    assert.equal(normalizeSessionOrigin(123), "chat");
    assert.equal(normalizeSessionOrigin(null), "chat");
  });
});
